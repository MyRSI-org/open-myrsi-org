// What a partner no longer shares. Its answer may list what still stands, by number (share.ts currentFor): what we hold of it beside
// that is closed here in the way each kind already closes, and opened again if the partner lists it again. No list, one we cannot read
// or one too long says nothing, and nothing is closed on it. A 15.x server sends none.
import { broadcastBulletin, broadcastSubject, dropAiReadsAfterWrite } from '../db/intelCommon.js';
import { markSubjectsStale, recomputeSubject } from '../db/intelStandingStore.js';
import { ORG, handleSupabaseError, log, nowIso, supabase } from './store.js';
import { some, everyRow } from './held.js';
import { bulletinIdFor, madeHere } from '../bulletinIds.js';
import { currentIds } from './numbers.js';
import type { LinkChannels } from './types.js';

/** What an advisory closed here says. How it stood is in the words: closing overwrites it, and it comes back as it was. */
export const WITHDRAWN_WORDS = 'Withdrawn by the partner.';
const WITHDRAWN_AS: Readonly<Record<string, string>> = {
    Active: WITHDRAWN_WORDS, Standing: `${WITHDRAWN_WORDS} It was a standing advisory.`, Claimed: `${WITHDRAWN_WORDS} It was claimed.`, Cancelled: `${WITHDRAWN_WORDS} It was cancelled.`,
};
const wasBefore = (reason: unknown): string | null => Object.keys(WITHDRAWN_AS).find((s) => WITHDRAWN_AS[s] === reason) ?? null;
/** Rows by a word of theirs, so that each word is one write. */
const by = (rows: readonly Row[], word: (r: Row) => string): Map<string, Row[]> => rows.reduce((m, r) => m.set(word(r), [...(m.get(word(r)) ?? []), r]), new Map<string, Row[]>());
/** Subjects judged again at once. The rest are marked, and the Intelligence round judges them within minutes. */
const JUDGED_NOW = 10;

type Row = { id: string } & Record<string, unknown>;
const idsOf = (rows: readonly Row[]): string[] => rows.map((r) => r.id);

/** The assessments these subjects' records counted in, made again. */
export async function judgeAgain(rows: readonly Row[], cause: 'advisory' | 'record'): Promise<void> {
    const subjects = [...new Set(rows.map((r) => r.subject_id).filter((s): s is string => typeof s === 'string'))];
    if (cause === 'record') await dropAiReadsAfterWrite(ORG, subjects);
    for (const s of subjects.slice(0, JUDGED_NOW)) await recomputeSubject(ORG, s, { cause, by: null });
    if (subjects.length > JUDGED_NOW) await markSubjectsStale(ORG, subjects.slice(JUDGED_NOW));
    broadcastSubject(ORG, null);
}

async function advisories(partnerId: string, current: ReadonlySet<string>): Promise<number> {
    const rows = await everyRow(() => supabase.from('warrants').select('id, external_id, status, closed_at, closed_by, closed_reason, subject_id').eq('organization_id', ORG).eq('source_feed_id', partnerId).not('external_id', 'is', null));
    const listed = (r: Row): boolean => current.has(String(r.external_id).toLowerCase());
    const gone = rows.filter((r) => !r.closed_at && !listed(r));
    // Only what was closed here for this reason. What one of us rescinded stays rescinded
    const back = rows.filter((r) => r.closed_at && !r.closed_by && wasBefore(r.closed_reason) !== null && listed(r));
    const now = nowIso();
    for (const [reason, of] of by(gone, (r) => WITHDRAWN_AS[String(r.status)] ?? WITHDRAWN_WORDS)) for (const ids of some(idsOf(of))) {
        const { error } = await supabase.from('warrants').update({ closed_at: now, closed_by: null, closed_reason: reason, status: 'Cancelled', updated_at: now }).eq('organization_id', ORG).eq('source_feed_id', partnerId).in('id', ids).is('closed_at', null);
        handleSupabaseError({ error, message: 'A withdrawn advisory was not closed' });
    }
    for (const [status, of] of by(back, (r) => wasBefore(r.closed_reason) ?? 'Active')) for (const ids of some(idsOf(of))) {
        const { error } = await supabase.from('warrants').update({ closed_at: null, closed_reason: null, status, updated_at: now }).eq('organization_id', ORG).eq('source_feed_id', partnerId).in('id', ids).is('closed_by', null);
        handleSupabaseError({ error, message: 'An advisory was not opened again' });
    }
    if (gone.length + back.length > 0) await judgeAgain([...gone, ...back], 'advisory');
    return gone.length;
}

async function reports(partnerId: string, current: ReadonlySet<string>): Promise<number> {
    const rows = await everyRow(() => supabase.from('intel_reports').select('id, external_id, review_state, accepted_at, subject_id').eq('organization_id', ORG).eq('source_feed_id', partnerId)
        .eq('origin', 'ext').is('created_by_id', null).not('external_id', 'is', null).in('review_state', ['accepted', 'unverified', 'withdrawn']));
    const listed = (r: Row): boolean => current.has(String(r.external_id).toLowerCase());
    const gone = rows.filter((r) => r.review_state !== 'withdrawn' && !listed(r));
    // Only a report's own filer may withdraw it here, and a partner's has none: one that is withdrawn was closed by this
    const back = rows.filter((r) => r.review_state === 'withdrawn' && listed(r));
    const set = async (of: readonly Row[], to: Record<string, unknown>, from: readonly string[]): Promise<void> => {
        for (const ids of some(idsOf(of))) {
            const { error } = await supabase.from('intel_reports').update(to).eq('organization_id', ORG).eq('source_feed_id', partnerId).in('id', ids).in('review_state', [...from]);
            handleSupabaseError({ error, message: 'A withdrawn report was not closed' });
        }
    };
    await set(gone, { review_state: 'withdrawn', withdrawn_at: nowIso() }, ['accepted', 'unverified']);
    await set(back.filter((r) => r.accepted_at), { review_state: 'accepted', withdrawn_at: null }, ['withdrawn']);
    await set(back.filter((r) => !r.accepted_at), { review_state: 'unverified', withdrawn_at: null }, ['withdrawn']);
    if (gone.length + back.length > 0) await judgeAgain([...gone, ...back], 'record');
    return gone.length;
}

/**
 * Closed here it is filed and keeps its end: an ending by one of us moves the end to that moment, and the clock files only what has
 * ended, so one that is filed ahead of its end was closed by this. One stored before bulletins carried their number runs out by itself,
 * a week after it was written at the latest.
 */
async function bulletins(partnerId: string, current: ReadonlySet<string>): Promise<number> {
    const now = nowIso();
    const rows = (await everyRow(() => supabase.from('intel_bulletins').select('id, filed_at').eq('organization_id', ORG).eq('source_feed_id', partnerId).gt('expires_at', now))).filter((r) => madeHere(r.id));
    const stands = new Set([...current].map((id) => bulletinIdFor(partnerId, id)));
    const gone = rows.filter((r) => !r.filed_at && !stands.has(r.id));
    const back = rows.filter((r) => r.filed_at && stands.has(r.id));
    for (const ids of some(idsOf(gone))) {
        const { error } = await supabase.from('intel_bulletins').update({ filed_at: now }).eq('organization_id', ORG).eq('source_feed_id', partnerId).in('id', ids).is('filed_at', null);
        handleSupabaseError({ error, message: 'A withdrawn bulletin was not ended' });
    }
    for (const ids of some(idsOf(back))) {
        const { error } = await supabase.from('intel_bulletins').update({ filed_at: null }).eq('organization_id', ORG).eq('source_feed_id', partnerId).in('id', ids).gt('expires_at', now);
        handleSupabaseError({ error, message: 'A bulletin was not opened again' });
    }
    for (const r of [...gone, ...back].slice(0, 20)) broadcastBulletin(ORG, r.id);
    return gone.length;
}

/** What was closed here because the partner no longer listed it: an advisory's and a report's number are theirs, a bulletin's the one made here. */
export async function closedAsWithdrawn(partnerId: string): Promise<Record<'reports' | 'warrants' | 'bulletins', Set<string>>> {
    const [r, w, b] = [
        await everyRow(() => supabase.from('intel_reports').select('id, external_id').eq('organization_id', ORG).eq('source_feed_id', partnerId).eq('origin', 'ext').is('created_by_id', null).not('external_id', 'is', null).eq('review_state', 'withdrawn')),
        await everyRow(() => supabase.from('warrants').select('id, external_id, closed_reason').eq('organization_id', ORG).eq('source_feed_id', partnerId).not('external_id', 'is', null).not('closed_at', 'is', null).is('closed_by', null)),
        await everyRow(() => supabase.from('intel_bulletins').select('id').eq('organization_id', ORG).eq('source_feed_id', partnerId).gt('expires_at', nowIso()).not('filed_at', 'is', null)),
    ];
    const theirs = (rows: readonly Row[]): Set<string> => new Set(rows.map((x) => String(x.external_id).toLowerCase()));
    return { reports: theirs(r), warrants: theirs(w.filter((x) => wasBefore(x.closed_reason) !== null)), bulletins: new Set(b.map((x) => x.id).filter(madeHere)) };
}

/** After an answer that came in whole. Each kind alone, and only one we take from this partner. `hidden`: listed, and not to be seen here (followed.ts). False when a kind could not be looked at. */
export async function closeWithdrawn(partnerId: string, want: LinkChannels, raw: unknown, hidden: ReadonlySet<string> = new Set()): Promise<boolean> {
    const said = (raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    let whole = true;
    for (const [on, kind, close] of [[want.reports, 'reports', reports], [want.warrants, 'warrants', advisories], [want.bulletins, 'bulletins', bulletins]] as const) {
        const current = on === true ? currentIds(said[kind]) : null;
        if (!current) continue;
        for (const id of hidden) current.delete(id);
        try {
            const closed = await close(partnerId, current);
            if (closed > 0) log.info('what a partner withdrew was closed here', { partnerId, kind, closed });
        } catch (err) {
            // The next answer lists it again
            whole = false;
            log.warn('what a partner withdrew was not closed', { partnerId, kind, err: err instanceof Error ? err.name : typeof err });
        }
    }
    return whole;
}
