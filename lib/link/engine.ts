// The link's round, once a minute: what is due for each partner, a few partners at a time, and never longer than its lease.
import { moduleSwitchOf } from '../db/common.js';
import { KEY_LOST_WORDS, ORG, callPartner, handleSupabaseError, log, nowIso, openKey, operationsChanged, partnersChanged, refuse, supabase } from './store.js';
import { answered, didNotAnswer, isSlow, markSlow, readPace, setAlert } from './state.js';
import { channelsOf, partnerIdOf, readTheirDirectory } from './partners.js';
import { REFUSED_STATE, owesAnswers, reconcile, sendAnswersAgain, unsentTo } from './guest.js';
import { pullIntel } from './intelIn.js';
import { isMyrsi } from '../myrsiAlly/store.js';
import { NOT_HERE_WORDS } from './partners.js';

/** Nothing starts after this much of a round. One call takes 25 seconds at the most, and the round's lease is 50. */
const ROUND_MS = 24_000;
const LAST_CALL_MS = 24_000;
/** One partner's share of a round: whoever answers slowly must not keep the others waiting. */
const VISIT_MS = 15_000;
const SLOW_VISIT_MS = 6_000;
const AT_ONCE = 3;
const AGAIN_MS = 30_000;

interface Runs { ops: number; intel: number; directory: number }
const last = new Map<string, Runs>();
const asked = new Map<string, number>();
/** How often in a row a partner's card was shut to us. */
const refusals = new Map<string, number>();
const REFUSALS_BEFORE_HIDING = 3;
export function forgetRuns(): void { last.clear(); asked.clear(); refusals.clear(); }

/** Each partner's own place in the minute, so that several are not all asked at once. */
export function offsetOf(partnerId: string, every: number): number {
    let h = 0;
    for (const c of partnerId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return h % every;
}

interface Row { id: string; base_url: string; channels: unknown; pairing_state: string; sync_health: string; sync_failures: number; sync_next_attempt_at: string | null; sync_alert: string | null; outbound_key_enc: string | null }
interface Due { ops: boolean; intel: boolean; directory: boolean }
const COLS = 'id, base_url, channels, pairing_state, sync_health, sync_failures, sync_next_attempt_at, sync_alert, outbound_key_enc';
const takesIntel = (channels: unknown): boolean => { const c = channelsOf(channels); return c.reports === true || c.warrants === true || c.bulletins === true; };

export const REFUSED_WORDS = 'This partner\'s server refuses us. They may have ended the partnership or switched Alliances off. Ask them.';
export const SLOW_WORDS = 'This partner\'s server answers slowly. Its news may come late.';

/**
 * What a partner's card says of the line itself. Shut to us again and again, its operations are no longer shown as if they were live:
 * it may have ended the partnership without reaching us. One open card brings them back.
 */
async function cardSays(p: Row, shut: boolean): Promise<void> {
    const times = shut ? (refusals.get(p.id) ?? 0) + 1 : 0;
    refusals.set(p.id, times);
    const hidden = p.pairing_state === REFUSED_STATE;
    if (shut ? hidden || times < REFUSALS_BEFORE_HIDING : !hidden) return;
    const { error } = await supabase.from('alliance_peers').update({ pairing_state: shut ? REFUSED_STATE : 'active', updated_at: nowIso() }).eq('organization_id', ORG).eq('id', p.id).eq('status', 'Active');
    if (error) { log.warn('whether a partner refuses us was not saved', { partnerId: p.id, code: error.code ?? null }); return; }
    log.info(shut ? 'a partner refuses us; its operations are hidden' : 'a partner takes our calls again; its operations are shown', { partnerId: p.id });
    operationsChanged();
}

/** Whether our key for this partner can still be opened. When it cannot, nothing can be asked, and that is said rather than passed over. */
async function opensKey(p: Row): Promise<boolean> {
    if (!p.outbound_key_enc || openKey(p.outbound_key_enc) !== null) return true;
    await setAlert(p.id, KEY_LOST_WORDS);
    return false;
}

async function visit(p: Row, due: Due, until: number): Promise<void> {
    const wasAway = p.sync_health === 'down' || Number(p.sync_failures) > 0;
    let late = false;
    let clean = true;
    let up = true;
    let alerted = false;
    let doubt = due.directory || p.pairing_state === REFUSED_STATE;
    /** One thing after another. What there was no time for stays due, so that a slow partner's Intelligence gets its turn too. */
    const line = async (what: string, work: () => Promise<void>, of?: keyof Runs): Promise<void> => {
        if (up && Date.now() > until) { late = true; clean = false; return; }
        const ran = last.get(p.id);
        if (ran && of) ran[of] = Date.now();
        if (!up) { clean = false; return; }
        try { await work(); } catch (err) {
            log.warn('a round with a partner failed', { partnerId: p.id, what, kind: err instanceof Error ? err.name : typeof err });
            up = false;
            clean = false;
            await didNotAnswer(p.id);
        }
    };
    if (due.ops) await line('operations', async () => {
        const r = await reconcile(p.id, until);
        if (r.up) {
            await answered(p.id);
            await supabase.from('alliance_peers').update({ ops_synced_at: nowIso() }).eq('organization_id', ORG).eq('id', p.id);
        }
        if (r.alert) { alerted = true; await setAlert(p.id, r.alert); }
        if ((r.up && !r.ok) || r.left > 0) clean = false;
        if (r.up && !r.ok) doubt = true;
    }, 'ops');
    if (due.intel) await line('intelligence', async () => {
        const got = await pullIntel(p.id, until + LAST_CALL_MS);
        if (got === 'refused') doubt = true;
        if (got !== 'in') clean = false;
        if (got === 'part') alerted = true;
    }, 'intel');
    if (due.directory) await line('directory', async () => { await readTheirDirectory(p.id); }, 'directory');
    // A no may only mean that a channel is shut. The card is open to every partner, so a no there means the key itself
    if (doubt) await line('card', async () => {
        const res = await callPartner(p.id, '/api/alliance/profile');
        if (res?.ok || res?.status === 403) await cardSays(p, res.status === 403);
        if (res?.status !== 403) return;
        alerted = true;
        await setAlert(p.id, REFUSED_WORDS);
    });
    // A partner that answers and still does not get through its share of the time
    if (up && isSlow(p.id) !== late) { markSlow(p.id, late); await answered(p.id); }
    if (late && up && !alerted) { alerted = true; await setAlert(p.id, SLOW_WORDS); }
    if (up && clean && !alerted && p.sync_alert) await setAlert(p.id, null);
    if (up && (wasAway || owesAnswers(p.id))) await sendAnswersAgain(p.id, wasAway).catch((err: unknown) => log.warn('our answers were not sent again', { partnerId: p.id, kind: err instanceof Error ? err.name : typeof err }));
}

/** One round over every partner. Nothing runs while Alliances is switched off. */
export async function linkRound(): Promise<void> {
    const { data, error } = await supabase.from('alliance_peers').select(COLS).eq('organization_id', ORG).eq('status', 'Active').order('id', { ascending: true }).limit(400);
    handleSupabaseError({ error, message: 'The partners could not be read' });
    // An org on myrsi.org has no server to ask: its line is lib/myrsiAlly/round.ts
    const paired = ((data ?? []) as Row[]).filter((p) => !isMyrsi(p));
    // First, so that a server with no partner asks for nothing else
    if (paired.length === 0) return;
    const pace = await readPace();
    if (!pace.enabled || await moduleSwitchOf(ORG, 'alliances') === false) return;
    const now = Date.now();
    const until = now + ROUND_MS;
    const every = { ops: pace.opsPollMinutes * 60_000, intel: pace.intelPollMinutes * 60_000, directory: pace.directoryHours * 3_600_000 };
    const queue: Array<{ p: Row; due: Due }> = [];
    for (const p of paired) {
        const down = p.sync_health === 'down';
        if (down && p.sync_next_attempt_at && Date.parse(p.sync_next_attempt_at) > now) continue;
        let ran = last.get(p.id);
        if (!ran) last.set(p.id, ran = { ops: now - every.ops + offsetOf(p.id, every.ops), intel: now - every.intel + offsetOf(p.id, every.intel), directory: now - every.directory + offsetOf(p.id, 10 * 60_000) });
        const due: Due = { ops: down || unsentTo(p.id) || now - ran.ops >= every.ops, intel: takesIntel(p.channels) && now - ran.intel >= every.intel, directory: now - ran.directory >= every.directory };
        if (!due.ops && !due.intel && !due.directory) continue;
        queue.push({ p, due });
    }
    // Whoever is slow comes after everybody else, and among them who has waited longest
    const waits = ({ p }: { p: Row }): number => last.get(p.id)!.ops;
    queue.sort((a, b) => Number(isSlow(a.p.id)) - Number(isSlow(b.p.id)) || waits(a) - waits(b));
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
        for (let next = queue.shift(); next && Date.now() < until; next = queue.shift()) {
            const at = Date.now();
            if (await opensKey(next.p)) await visit(next.p, next.due, Math.min(until, at + (isSlow(next.p.id) ? SLOW_VISIT_MS : VISIT_MS)));
        }
    }));
}

/** Somebody pressed Sync now: everything for one partner, whatever is due, and also while it is down. */
export async function syncNow(rawId: unknown): Promise<void> {
    const partnerId = partnerIdOf(rawId);
    if (Date.now() - (asked.get(partnerId) ?? 0) < AGAIN_MS) throw refuse('A sync was just asked for. Wait half a minute.', 'link.refused', { partnerId }, 429);
    const { data, error } = await supabase.from('alliance_peers').select(COLS).eq('organization_id', ORG).eq('id', partnerId).eq('status', 'Active').maybeSingle();
    handleSupabaseError({ error, message: 'The partner could not be read' });
    if (!data) throw refuse('This partner is not connected.', 'link.refused', { partnerId }, 409);
    if (isMyrsi(data)) throw refuse(NOT_HERE_WORDS, 'link.refused', { partnerId }, 409);
    asked.set(partnerId, Date.now());
    await readPace();
    const p = data as Row;
    if (!await opensKey(p)) throw refuse(KEY_LOST_WORDS, 'link.refused', { partnerId }, 409);
    await visit(p, { ops: true, intel: takesIntel(p.channels), directory: true }, Date.now() + ROUND_MS);
    partnersChanged();
}
