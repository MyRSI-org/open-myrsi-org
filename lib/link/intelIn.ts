// What partners share with us: fetched here, and stored by the same import as any outside feed.
import { caveatsAllMatched, importPartnerAnswer } from '../db/intel.js';
import { feedHoldsBlock } from '../db/intelSources.js';
import { feedJsonWithinBounds } from '../intelFeedImport.js';
import { ORG, callPartner, handleSupabaseError, log, nowIso, objectOf, supabase } from './store.js';
import { RECORDS_A_DAY, answered, currentPace, didNotAnswer, roomToday, setAlert, storedToday } from './state.js';
import { channelsOf } from './partners.js';
import { nameOf } from './names.js';
import { followChanges } from './followed.js';
import { closeWithdrawn } from './withdrawn.js';
import { bulletinIdFor } from '../bulletinIds.js';
import { KINDS, deletedHere, heldAmong, heldFrom, knownOf, lacking, numberOf, sift, type Lists } from './held.js';

export const SKIPPED_WORDS = (n: number): string => `${n === 1 ? 'One record' : `${n} records`} of this partner could not be taken in: a marker on them is not one of ours.`;
export const LEFT_OUT_WORDS = (n: number): string => `${n === 1 ? 'One record' : `${n} records`} of this partner could not be stored here, twice in a row.`;
export const NOT_DONE_WORDS = 'The last intelligence from this partner did not come in whole. It is asked for again.';

export const DAY_FULL_WORDS = `This partner sent more than ${RECORDS_A_DAY.toLocaleString('en-GB')} records today. The rest comes in tomorrow.`;

/** Partners whose last answer was cut: the next pull starts exactly where it ended. Asked to overlap, one with many records in that time would send the same page for ever. */
const carriesOn = new Set<string>();
/** A moment as the partner wrote it, to the fraction of a second its database counts in. */
const EXACT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)$/;

/** Partners we are asking right now: one pull at a time. */
const asking = new Set<string>();
/** Markers of a partner's that we wait for. More than these are not remembered. */
const MISSING_MAX = 100;
/** Pages of a cut answer taken one after another, so that somebody with years of records is not an hour behind. Nothing is asked in the last call's time. */
const PAGES_AT_ONCE = 4;
const LAST_CALL_MS = 24_000;
/** One pull of a partner's intelligence, done by `end`. `part` when it is not all in; the next pull asks for the rest. */
export async function pullIntel(partnerId: string, end = Infinity): Promise<'in' | 'part' | 'refused'> {
    if (asking.has(partnerId)) return 'part';
    asking.add(partnerId);
    try {
        for (let page = 1; ; page += 1) {
            const got = await pull(partnerId, end);
            if (got !== 'in' || !carriesOn.has(partnerId) || page >= PAGES_AT_ONCE || Date.now() > end - LAST_CALL_MS) return got;
        }
    } finally { asking.delete(partnerId); }
}
async function pull(partnerId: string, end: number): Promise<'in' | 'part' | 'refused'> {
    const { data: p, error } = await supabase.from('alliance_peers').select('id, label, peer_org_name, base_url, channels, inbound_max_clearance, intel_synced_at, intel_markers_missing, last_contact_at, created_at')
        .eq('organization_id', ORG).eq('id', partnerId).eq('status', 'Active').maybeSingle();
    handleSupabaseError({ error, message: 'The partner could not be read' });
    if (!p) return 'in';
    const want = channelsOf(p.channels);
    if (!want.reports && !want.warrants && !want.bulletins) return 'in';
    // The source every record is filed under. A partner Intelligence has closed as a source brings nothing in
    const { data: source, error: sourceError } = await supabase.from('trusted_intel_feeds').select('id').eq('organization_id', ORG).eq('id', partnerId).maybeSingle();
    handleSupabaseError({ error: sourceError, message: 'The partner\'s source could not be read' });
    if (!source) { log.error('a partner has no source row; nothing is taken in', { partnerId }); return 'part'; }
    if (await feedHoldsBlock(ORG, partnerId, null)) return 'in';

    if (roomToday(partnerId) === 0) { await setAlert(partnerId, DAY_FULL_WORDS); return 'part'; }

    const { data: ours, error: oursError } = await supabase.from('security_limiting_markers').select('id, code').eq('organization_id', ORG).order('id', { ascending: true }).limit(1000);
    handleSupabaseError({ error: oursError, message: 'Our markers could not be read' });
    const codes = (ours ?? []) as Array<{ id: number; code: string }>;
    // A marker that kept records out is one of ours now: they are older than the next question, so everything is asked for once more
    const waitsFor = ((p.intel_markers_missing ?? []) as string[]).filter((c) => !caveatsAllMatched([c], codes));
    const again = waitsFor.length < (p.intel_markers_missing ?? []).length;
    const from = again ? null : p.intel_synced_at && carriesOn.has(partnerId) ? String(p.intel_synced_at) : p.intel_synced_at ? new Date(Date.parse(String(p.intel_synced_at)) - currentPace().cursorOverlapMinutes * 60_000).toISOString() : null;
    let res;
    try { res = await callPartner(partnerId, `/api/alliance/data?current=1${from ? `&since=${encodeURIComponent(from)}` : ''}`); } catch (err) {
        log.warn('a partner\'s intelligence could not be fetched', { partnerId, kind: err instanceof Error ? err.name : typeof err });
        await didNotAnswer(partnerId);
        return 'part';
    }
    if (!res) return 'part';
    // A no is an answer, and a server that is there
    if (res.status === 403) return 'refused';
    // Too many calls in this minute: nothing came, and it is no trouble of the partner's
    if (res.status === 429) return 'part';
    if (!res.ok) { if (res.status >= 500) await didNotAnswer(partnerId); return res.status < 500 ? 'in' : 'part'; }
    await answered(partnerId);
    const raw = feedJsonWithinBounds(res.body) ? objectOf(res.body) : null;
    if (!raw) { await setAlert(partnerId, NOT_DONE_WORDS); return 'part'; }

    const meta = (raw._meta !== null && typeof raw._meta === 'object' ? raw._meta : {}) as Record<string, unknown>;
    // The partner's clock, not ours. A time in the future would skip everything until then
    const said = [meta.fetchedAt, raw.fetchedAt].find((t): t is string => typeof t === 'string' && t.length <= 40 && Number.isFinite(Date.parse(t)));
    const at = Math.min(said ? Date.parse(said) : Date.now(), Date.now() + 5 * 60_000);
    const readFrom = said && EXACT.test(said) && at === Date.parse(said) ? said : new Date(at).toISOString();
    const list = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, 1000).filter((x) => x !== null && typeof x === 'object') : []);
    const lists: Lists = { reports: want.reports ? list(raw.reports) : [], warrants: want.warrants ? list(raw.warrants) : [], bulletins: want.bulletins ? list(raw.bulletins) : [] };
    const inbound = Number(p.inbound_max_clearance) || 0;

    // A 15.x server gives its own clock (…Z), or for an answer it cut the moment of a record, as its database writes it (…+00:00)
    const more = meta.more === true || (raw.current === undefined && said !== undefined && !said.endsWith('Z'));

    // Only what is new costs anything: a page that is mostly here already is done in time however slow the database is
    const held = await heldFrom(partnerId, want);
    const deleted = await deletedHere(partnerId);
    const known = knownOf(partnerId, JSON.stringify([inbound, want.reports === true, want.warrants === true, want.bulletins === true, codes.map((c) => c.code).sort()]));
    const { take, tried, refused, marked, codes: missing } = sift(partnerId, lists, [held.keys, deleted, known.here], inbound, codes);

    const out = await importPartnerAnswer({
        id: partnerId, organization_id: ORG, label: nameOf(p), url: String(p.base_url), api_key: '', last_synced_at: from, created_at: String(p.created_at), partner_organization_id: null,
        sync_reports: want.reports === true, sync_warrants: want.warrants === true, sync_bulletins: want.bulletins === true, inbound_max_clearance: inbound,
    }, take, readFrom, Math.min(Date.now() + 25_000, end), (theirs) => bulletinIdFor(partnerId, theirs), (kind, theirs) => { const key = numberOf(kind, partnerId, theirs); if (key) known.here.add(key); });
    storedToday(partnerId, out.reports + out.warrants + out.bulletins);
    if (out.outcome !== 'ok' && out.outcome !== 'held') { await setAlert(partnerId, NOT_DONE_WORDS); return 'part'; }
    for (const key of await heldAmong(partnerId, tried)) held.keys.add(key);
    for (const key of [...refused, ...marked]) known.passed.add(key);
    const notIn = tried.filter((key) => !held.keys.has(key) && !known.here.has(key));
    const lost = notIn.filter((key) => known.failed.has(key) && !known.passed.has(key));
    const failed = notIn.filter((key) => !known.failed.has(key));
    for (const key of failed) known.failed.add(key);
    for (const key of lost) known.passed.add(key);
    if (failed.length + lost.length > 0) log.warn('records of a partner were not stored', { partnerId, first: failed.length, again: lost.length });
    // Offered again once: a record that can never be stored must not hold back everything after it
    if (failed.length > 0) { await setAlert(partnerId, NOT_DONE_WORDS); return 'part'; }

    // The partner lists records it never offered us: they are older than its switch, its level or ours. Everything is asked for once
    // more, from the beginning. What does not come then is known as passed, so that this ends. Not in the middle of its pages.
    const lack = more ? [] : lacking(partnerId, want, raw.current, held, [deleted, known.passed, known.here]);
    // A partner that tells no list and had nothing at all is asked from the beginning until it has
    const nothing = from === null && raw.current === undefined && !more && KINDS.every((k) => lists[k].length === 0);
    // A record held back for its marker is told about once and then passed by, or everything after it would wait for ever
    const next = lack.length > 0 || nothing ? null : out.cursor ?? (out.outcome === 'held' ? readFrom : null);
    if (next !== null || lack.length > 0) {
        // Only if it is still what this pull went by: somebody may have let in more meanwhile, and that starts from the beginning
        const waits = [...new Set([...waitsFor, ...missing])].slice(0, MISSING_MAX);
        const q = supabase.from('alliance_peers').update({ intel_synced_at: next, intel_markers_missing: waits, updated_at: nowIso() }).eq('organization_id', ORG).eq('id', partnerId).eq('inbound_max_clearance', inbound);
        const { data: wrote, error: notWrote } = await (p.intel_synced_at ? q.eq('intel_synced_at', p.intel_synced_at) : q.is('intel_synced_at', null)).select('id');
        if (notWrote || (wrote ?? []).length === 0) { log.warn('where a partner\'s next pull starts was not saved', { partnerId, code: notWrote?.code ?? null }); return 'part'; }
        if (more) carriesOn.add(partnerId); else carriesOn.delete(partnerId);
        if (lack.length > 0) log.info('a partner lists records we do not have; everything is asked for once more', { partnerId, records: lack.length });
        for (const key of lack) known.passed.add(key);
    }
    await closeWithdrawn(partnerId, want, raw.current, await followChanges(partnerId, want, raw.current, codes));
    const skipped = marked.length + out.held;
    if (skipped > 0) { await setAlert(partnerId, SKIPPED_WORDS(skipped)); return 'part'; }
    if (lost.length > 0) { await setAlert(partnerId, LEFT_OUT_WORDS(lost.length)); return 'part'; }
    return 'in';
}
