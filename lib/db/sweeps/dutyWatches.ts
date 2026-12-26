// =============================================================================
// The watch tick, inside duty_cleanup.
// =============================================================================
// Three passes. The first two are claim-first on the slot's own column, so two replicas (the lease fails open) write one
// notice between them:
//   - the reminder: within 15 minutes before a held slot starts, its holder is told "Your watch starts soon" (fyi, self,
//     `ops_duty`, linked to the cover), claim-first on `reminded_at IS NULL`. Skipped, and left unclaimed, when the holder
//     is already on duty, away over the slot, deleted or on the Client ROLE ID;
//   - the no-show: 15 minutes into a held slot and 15 minutes after its claim (a fresh taker is not owed at once) whose
//     holder has no live shift (a deleted member's or a Client's never covers, onlyEligible's rule), claim-first on
//     `gap_told_at IS NULL` (the claim every owing path makes, so a drop racing it owes the slot once), then the keepers'
//     gap (tellWatchGap). A take or a start resets the claim, so each holding's no-show is owed. The away holder is not
//     skipped here: their slot is uncovered;
//   - the end: settleEndedWatches for every org with an ended slot still carrying a claim column, or a gap older than any
//     slot it could name (its slot gone). Both are read by slot, never by the keepers' copies of a gap.
// The first two run only for an org in Watches mode, not suspended and not locked over its cap (gateVerdict), its Client role
// placed; the end runs for every org (it decides nothing: it clears the claim columns and resolves `system:expired`). It
// never writes a holder and never records who turned up. No sweep-log line: a count of no-shows is an attendance figure.
// Never throws: a read that fails skips what it could not judge, and the next minute tries again. The three passes'
// candidates come from ONE keyset read (16.0.6 perf): the OR of the three rules (passRule, one definition each), whose time
// filters are disjoint (a slot runs 30 minutes to 12 hours, 031's window check), selecting DUE_COLS, never a claim column,
// and split in code by the slot's times (passOfSlot). That read failing skips the reminder and the no-show for the minute, as
// a failed reminder read always has, while the end reads its own as before (its own read was never held by the reminder's);
// reaching its page limit reads each pass on its own as before, each with its own page-limit warning, so no pass is cut
// shorter than its own read cuts it. The stale gaps read is a backstop: run by duty_cleanup at most once per five minutes
// (lib/cronBackstop.ts), so a gap whose slot is gone is settled up to five minutes later; an idle minute costs one read, and
// two in the minute the backstop runs.

import { supabase, getSystemRoles } from '../common.js';
import { gateVerdict } from './orgGate.js';
import { readDutySettings } from '../duty.js';
import { notify } from '../notifications.js';
import { readAwaySpellsOf } from '../absences.js';
import { coverLink, liveShiftHolders, readHolders, settleEndedWatches, tellWatchGap, WATCH_GAP_STALE_MS } from '../dutyWatches.js';
import { chunksOf } from '../exactReads.js';
import { quoteFilterValue } from '../../pgrest.js';
import { watchInAway, WATCH_REMIND_BEFORE_MS, WATCH_TAKE_AFTER_MS } from '../../dutyWatch.js';
import { log as baseLog } from '../../log.js';
import type { Backstop } from '../../cronBackstop.js';
import { applyMinuteDue, fromPassTerms, staleGapDue, type MinuteDueAnswer, type MinuteDuePredicate } from './minuteDue.js';

const log = baseLog.child({ module: 'db.sweeps.dutyWatches' });

/** Rows per keyset page (well under max-rows; a short page is never the end). */
const PAGE = 500;
/** Pages a pass reads in one tick (10,000 slots); the rest wait a minute. */
const MAX_PAGES = 20;
/** Tier rows read in one go (the pricing ladder is a handful of rows). */
const TIER_READ_CAP = 100;
/** The slot columns the tick reads: never `reminded_at` / `gap_told_at` (filtered in SQL, never returned). */
const DUE_COLS = 'id, organization_id, starts_at, ends_at, holder_id';

export interface DueSlot { id: string; organization_id: string; starts_at: string; ends_at: string; holder_id: number }

export interface WatchTickResult { orgs: number; reminded: number; gaps: number; settled: number }

export type Pass = 'reminder' | 'noShow' | 'ended';
export const PASSES: readonly Pass[] = Object.freeze(['reminder', 'noShow', 'ended'] as const);

/** One condition of a pass's rule, as a logic-tree term (`col.op.value`). */
export interface PassTerm { column: string; op: 'is' | 'not.is' | 'gt' | 'lte'; value: string | null }

/**
 * ONE definition of each pass's rule: a list of conjunctions (any of them). Each pass's own read applies its list, the one
 * read applies the three lists together (passTree), so the combined read and the per-pass reads cannot drift apart
 * (tests/watchTickOneRead.test.ts). The time filters are disjoint: the reminder's slot starts after now, the no-show's
 * started 15 minutes or more ago and ends after now, the end's ended by now; passOfSlot splits on exactly those times.
 */
export function passRule(pass: Pass, nowMs: number): ReadonlyArray<readonly PassTerm[]> {
    const nowIso = new Date(nowMs).toISOString();
    if (pass === 'reminder') {
        return [[
            { column: 'holder_id', op: 'not.is', value: null },
            { column: 'reminded_at', op: 'is', value: null },
            { column: 'starts_at', op: 'gt', value: nowIso },
            { column: 'starts_at', op: 'lte', value: new Date(nowMs + WATCH_REMIND_BEFORE_MS).toISOString() },
        ]];
    }
    if (pass === 'noShow') {
        const due = new Date(nowMs - WATCH_TAKE_AFTER_MS).toISOString();
        return [[
            { column: 'holder_id', op: 'not.is', value: null },
            { column: 'gap_told_at', op: 'is', value: null },
            { column: 'starts_at', op: 'lte', value: due },
            { column: 'claimed_at', op: 'lte', value: due },
            { column: 'ends_at', op: 'gt', value: nowIso },
        ]];
    }
    // An ended slot still carrying either claim column.
    return [
        [{ column: 'ends_at', op: 'lte', value: nowIso }, { column: 'reminded_at', op: 'not.is', value: null }],
        [{ column: 'ends_at', op: 'lte', value: nowIso }, { column: 'gap_told_at', op: 'not.is', value: null }],
    ];
}

/** These passes' rules as one PostgREST logic tree (`.or()`): any conjunction of any of them. */
export function passTree(passes: readonly Pass[], nowMs: number): string {
    const term = (t: PassTerm) => `${t.column}.${t.op}.${t.value === null ? 'null' : quoteFilterValue(t.value)}`;
    return passes.flatMap((p) => passRule(p, nowMs)).map((conj) => `and(${conj.map(term).join(',')})`).join(',');
}

/** The three passes' rules in the minute's due question's grammar (lib/db/sweeps/minuteDue.ts): the duty_watches check, term for term. */
export function watchTickDue(nowMs: number): MinuteDuePredicate[] {
    return PASSES.flatMap((p) => passRule(p, nowMs)).map(fromPassTerms);
}

/** The stale gaps read's rule at `nowMs` (staleGapDue, the definition the minute's due question asks too). */
export function staleGapsDue(nowMs: number): MinuteDuePredicate {
    return staleGapDue(new Date(nowMs - WATCH_GAP_STALE_MS).toISOString());
}

/**
 * Whether a timestamp the database answered is strictly later than `ms`, exactly: Date.parse drops the microseconds Postgres
 * keeps, so an instant within the same millisecond is later only when a digit past the millisecond is not zero.
 */
export function laterThan(ts: string, ms: number): boolean {
    const t = Date.parse(ts);
    if (t !== ms) return t > ms;
    const beyond = /\.\d{3}(\d+)/.exec(ts)?.[1] ?? '';
    return /[1-9]/.test(beyond);
}

/** Which pass a slot the one read answered belongs to, by its times alone (the rules' time filters are disjoint). */
export function passOfSlot(slot: { starts_at: string; ends_at: string }, nowMs: number): Pass {
    if (laterThan(slot.starts_at, nowMs)) return 'reminder';
    if (!laterThan(slot.ends_at, nowMs)) return 'ended';
    return 'noShow';
}

/** A slot the tick read: its id and org, and the due columns when its read selected them. */
export type Candidate = { id: string; organization_id: string } & Partial<DueSlot>;

/** One pass's candidates across every org, keyset-paged on id until a page comes back empty. Throws on a failed read. */
export async function readPassCandidates(pass: Pass, nowMs: number): Promise<Candidate[]> {
    const out: Candidate[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        let q = supabase.from('duty_watches').select(pass === 'ended' ? 'id, organization_id' : DUE_COLS).or(passTree([pass], nowMs));
        if (after !== null) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        if (error) throw new Error(`watch tick: the ${pass} read failed (${error.code ?? 'error'})`);
        const rows = (data ?? []) as unknown as Candidate[];
        if (rows.length === 0) return out;
        out.push(...rows);
        const last = rows[rows.length - 1].id;
        if (after !== null && last <= after) throw new Error('watch tick: the read did not advance');
        after = last;
    }
    log.warn('watch tick: a pass hit its page limit; the rest wait a minute', { pass });
    return out;
}

/**
 * The three passes' candidates from ONE keyset read (the OR of their rules, DUE_COLS), split by passOfSlot. Throws when the
 * read failed or did not advance (the reminder and the no-show wait for the next minute; the end reads its own). Null when it reached MAX_PAGES: the
 * caller then reads each pass on its own (readPassCandidates), so a pass is never cut shorter than its own read would cut it,
 * and each keeps its own page-limit warning.
 */
export async function readAllCandidates(nowMs: number, maxPages: number = MAX_PAGES): Promise<Record<Pass, Candidate[]> | null> {
    const out: Record<Pass, Candidate[]> = { reminder: [], noShow: [], ended: [] };
    const tree = passTree(PASSES, nowMs);
    let after: string | null = null;
    for (let page = 0; page < maxPages; page++) {
        let q = supabase.from('duty_watches').select(DUE_COLS).or(tree);
        if (after !== null) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        if (error) throw new Error(`watch tick: the one read failed (${error.code ?? 'error'})`);
        const rows = (data ?? []) as unknown as DueSlot[];
        if (rows.length === 0) return out;
        for (const r of rows) out[passOfSlot(r, nowMs)].push(r);
        const last = rows[rows.length - 1].id;
        if (after !== null && last <= after) throw new Error('watch tick: the one read did not advance');
        after = last;
    }
    // Ten thousand slots due in one minute: each pass reads its own, as before.
    return null;
}

/**
 * The orgs with an open gap older than any slot it could name (its slot is gone). Throws on a failed read. `full`: the read
 * reached its page limit, so more orgs wait (the backstop then runs again the next minute, not five on).
 */
async function orgsWithStaleGaps(nowMs: number): Promise<{ orgs: Set<string>; full: boolean }> {
    const out = new Set<string>();
    let after: number | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        let q = applyMinuteDue(supabase.from('notifications')
            .select('id, organization_id'), staleGapsDue(nowMs));
        if (after !== null) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        if (error) throw new Error(`watch tick: the open gaps read failed (${error.code ?? 'error'})`);
        const rows = (data ?? []) as Array<{ id: number; organization_id: string }>;
        if (rows.length === 0) return { orgs: out, full: false };
        for (const r of rows) out.add(r.organization_id);
        const last = rows[rows.length - 1].id;
        if (after !== null && last <= after) throw new Error('watch tick: the open gaps read did not advance');
        after = last;
    }
    // The orgs found are settled, and each settle closes a page of them, so the rest come up in the runs after.
    log.warn('watch tick: the stale gaps read hit its page limit; the rest wait for the next run');
    return { orgs: out, full: true };
}

/** Of these orgs, those not suspended and not locked over their cap (the Government clock's gateVerdict). Throws on a failed read. */
async function openOrgsAmong(orgIds: readonly string[], nowMs: number): Promise<Set<string>> {
    type Facts = NonNullable<Parameters<typeof gateVerdict>[0]>;
    const facts = new Map<string, Facts>();
    for (const chunk of chunksOf([...orgIds])) {
        const { data, error } = await supabase.from('organizations')
            .select('id, suspended_at, subscription_status, member_count, over_cap_grace_until, pricing_tier')
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) throw new Error('watch tick: the orgs could not be read');
        for (const row of (data ?? []) as Facts[]) facts.set(row.id, row);
    }
    const tiers = [...new Set([...facts.values()].map((o) => o.pricing_tier || 'free'))];
    const tierMax = new Map<string, number | null>();
    if (tiers.length > 0) {
        const { data, error } = await supabase.from('pricing_tiers')
            .select('tier_name, max_members')
            .eq('is_active', true)
            .in('tier_name', tiers)
            .order('tier_name', { ascending: true })
            .limit(TIER_READ_CAP);
        if (error) throw new Error('watch tick: the member caps could not be read');
        for (const row of (data ?? []) as Array<{ tier_name: string; max_members: number | null }>) tierMax.set(row.tier_name, row.max_members);
    }
    return new Set(orgIds.filter((id) => gateVerdict(facts.get(id), tierMax, nowMs).ok));
}

/** Who among the holders covers now: on a live shift, not deleted, not on the Client role. */
async function coveringHolders(organizationId: string, holderIds: readonly number[], clientRoleId: number, nowMs: number) {
    const [facts, onDuty] = await Promise.all([
        readHolders(organizationId, holderIds, clientRoleId),
        liveShiftHolders(organizationId, holderIds, nowMs),
    ]);
    return { facts, covering: new Set(holderIds.filter((id) => onDuty.has(id) && facts.get(id)?.eligible === true)) };
}

/** The reminders of one org's due slots; the count told. Throws on a failed read (the org is skipped this minute). */
async function remindOrg(organizationId: string, slots: readonly DueSlot[], clientRoleId: number, nowMs: number): Promise<number> {
    const holderIds = [...new Set(slots.map((s) => s.holder_id))];
    const { facts, covering } = await coveringHolders(organizationId, holderIds, clientRoleId, nowMs);
    const spells = await readAwaySpellsOf(organizationId, holderIds, new Date(nowMs));
    const nowIso = new Date(nowMs).toISOString();
    let told = 0;
    for (const slot of slots) {
        const holder = slot.holder_id;
        if (facts.get(holder)?.eligible !== true || covering.has(holder)) continue;
        const spell = spells.get(holder);
        if (spell && watchInAway({ startsAt: slot.starts_at, endsAt: slot.ends_at }, spell)) continue;
        try {
            const { data, error } = await supabase.from('duty_watches')
                .update({ reminded_at: nowIso })
                .eq('id', slot.id)
                .eq('organization_id', organizationId)
                .eq('holder_id', holder)
                .is('reminded_at', null)
                .gt('starts_at', nowIso)
                .select('id');
            if (error) { log.warn('watch tick: a reminder claim failed', { organizationId, code: error.code }); continue; }
            if (((data ?? []) as unknown[]).length === 0) continue; // another replica, or the slot moved on
            await notify({
                organizationId,
                to: { users: [holder] },
                kind: 'fyi',
                category: 'ops_duty',
                source: 'duty',
                sourceId: slot.id,
                type: 'duty_watch_reminder',
                title: 'Your watch starts soon',
                link: coverLink(slot.starts_at),
            });
            told += 1;
        } catch (err) {
            log.warn('watch tick: a reminder could not be sent', { organizationId, err });
        }
    }
    return told;
}

/** The no-shows of one org's running slots, each owed once; the count owed. Throws on a failed read. */
async function noShowOrg(organizationId: string, slots: readonly DueSlot[], clientRoleId: number, nowMs: number): Promise<number> {
    const holderIds = [...new Set(slots.map((s) => s.holder_id))];
    const { covering } = await coveringHolders(organizationId, holderIds, clientRoleId, nowMs);
    const nowIso = new Date(nowMs).toISOString();
    const due = new Date(nowMs - WATCH_TAKE_AFTER_MS).toISOString();
    let owed = 0;
    for (const slot of slots) {
        if (covering.has(slot.holder_id)) continue;
        try {
            const { data, error } = await supabase.from('duty_watches')
                .update({ gap_told_at: nowIso })
                .eq('id', slot.id)
                .eq('organization_id', organizationId)
                .eq('holder_id', slot.holder_id)
                .is('gap_told_at', null)
                .lte('starts_at', due)
                .lte('claimed_at', due)
                .gt('ends_at', nowIso)
                .select('id');
            if (error) { log.warn('watch tick: a no-show claim failed', { organizationId, code: error.code }); continue; }
            if (((data ?? []) as unknown[]).length === 0) continue; // owed by a drop or another replica, or taken since
            await tellWatchGap(organizationId, slot);
            owed += 1;
        } catch (err) {
            log.warn('watch tick: a no-show gap could not be owed', { organizationId, err });
        }
    }
    return owed;
}

const byOrg = (rows: readonly DueSlot[]): Map<string, DueSlot[]> => {
    const out = new Map<string, DueSlot[]>();
    for (const r of rows) {
        if (typeof r.holder_id !== 'number') continue;
        const list = out.get(r.organization_id) ?? [];
        list.push(r);
        out.set(r.organization_id, list);
    }
    return out;
};

/**
 * The watch tick (duty_cleanup's second half). Never throws. `onePages`: the one read's page limit (MAX_PAGES; a test shrinks it).
 * `staleGaps`: the stale gaps read's backstop: given, that read runs only when it is due and is marked run once it answered in full
 * (read to its end, each org it named settled), so it costs one read per five minutes, not one a minute; absent, it runs every call.
 * The reminder, the no-show and the end of a slot still run every minute. `due`: the minute's due answer (lib/db/sweeps/minuteDue.ts,
 * read at `now`): duty_watches answered idle, no slot is read (the one read would have found none of the three passes' rows);
 * notifications answered idle (asked only when the backstop is due), the stale gaps read is not made and the backstop is marked run,
 * as a read that found nothing is. Absent, or not answered, every read runs as before.
 */
export async function runWatchTick(now: Date = new Date(), onePages: number = MAX_PAGES, staleGaps?: Backstop, due?: Pick<MinuteDueAnswer, 'mayHave'>): Promise<WatchTickResult> {
    const nowMs = now.getTime();
    const result: WatchTickResult = { orgs: 0, reminded: 0, gaps: 0, settled: 0 };
    const slotsIdle = due !== undefined && !due.mayHave('duty_watches');
    const gapsIdle = due !== undefined && !due.mayHave('notifications');

    // One read for the three passes (readAllCandidates); past its page limit, each its own. A failed read skips the reminder
    // and the no-show this minute (as a failed reminder read always did), and the end still reads its own, as it always has.
    let one: Record<Pass, Candidate[]> | null = null;
    let oneFailed = false;
    try {
        one = slotsIdle ? { reminder: [], noShow: [], ended: [] } : await readAllCandidates(nowMs, onePages);
    } catch (err) {
        oneFailed = true;
        log.warn('watch tick: the slots could not be read; the reminders and no-shows wait for the next minute', { err });
    }
    const candidates = async (pass: Pass): Promise<Candidate[]> => {
        if (one) return one[pass];
        if (oneFailed && pass !== 'ended') throw new Error('watch tick: the one read failed');
        return readPassCandidates(pass, nowMs);
    };

    // The reminder and the no-show: orgs in Watches mode, open, their Client role placed.
    try {
        const reminders = byOrg((await candidates('reminder')) as DueSlot[]);
        const noShows = byOrg((await candidates('noShow')) as DueSlot[]);
        const orgIds = [...new Set([...reminders.keys(), ...noShows.keys()])];
        const open = orgIds.length > 0 ? await openOrgsAmong(orgIds, nowMs) : new Set<string>();
        for (const organizationId of orgIds) {
            if (!open.has(organizationId)) continue;
            try {
                if ((await readDutySettings(organizationId)).mode !== 'watches') continue;
                const clientRoleId = (await getSystemRoles(organizationId)).client?.id;
                if (typeof clientRoleId !== 'number') {
                    log.warn('watch tick: the Client role cannot be placed; the org waits', { organizationId });
                    continue;
                }
                result.orgs += 1;
                const due = reminders.get(organizationId);
                if (due) result.reminded += await remindOrg(organizationId, due, clientRoleId, nowMs);
                const running = noShows.get(organizationId);
                if (running) result.gaps += await noShowOrg(organizationId, running, clientRoleId, nowMs);
            } catch (err) {
                log.warn('watch tick: an org was skipped this minute', { organizationId, err });
            }
        }
    } catch (err) {
        log.warn('watch tick: the reminders and no-shows were skipped this minute', { err });
    }

    // The end: every org with an ended slot still flagged, or a stale gap, whatever its mode or state.
    try {
        const ended = await candidates('ended');
        const orgIds = new Set(ended.map((r) => r.organization_id));
        // The stale gaps backstop is marked run only once it answered in full: its read neither failed nor reached its page
        // limit, and every org it named was settled. Otherwise the next minute reads it again, as every minute did before.
        let gapsRead = false;
        let gapsDone = true;
        let gapOrgs = new Set<string>();
        if (!staleGaps || staleGaps.due(nowMs)) {
            const stale = gapsIdle ? { orgs: new Set<string>(), full: false } : await orgsWithStaleGaps(nowMs);
            gapOrgs = stale.orgs;
            gapsRead = true;
            gapsDone = !stale.full;
            for (const org of gapOrgs) orgIds.add(org);
        }
        for (const organizationId of orgIds) {
            try {
                const { resolved } = await settleEndedWatches(organizationId, now);
                result.settled += resolved;
            } catch (err) {
                if (gapOrgs.has(organizationId)) gapsDone = false;
                log.warn('watch tick: an org could not be settled this minute', { organizationId, err });
            }
        }
        if (gapsRead && gapsDone) staleGaps?.ran(nowMs);
    } catch (err) {
        log.warn('watch tick: the ends were skipped this minute', { err });
    }
    return result;
}
