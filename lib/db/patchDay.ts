// v16 Events EA, patch day. The operator types a patch's label in the operator and presses Offer; each org with
// Quartermaster or Warehouse on owes ONE decision to its `admin:data:era` holders who can open Logistics
// (lib/patchDayReach.ts): Start the era (the existing typed confirm, by either door) or Not this patch. A row of kind
// 'patch_day' in org_events carries the offer and its state.
//
// THE OWED ROW (written only together with every path that resolves it). action, category work, push false, source
// `patch_day_offer`, subject the row's id. Its resolve pairs, each in this file: Start the era takePatchOfferForEra, from
// the logistics:start_era handler (either door): offered -> taken, by the member Not this patch declinePatchOffer
// (logistics:patch_decline): offered -> declined, by the member a newer patch offerPatchDay supersedes every open offer of
// another label first: system:superseded. A superseded row
//                   was never decided, so a press of ITS label offers it again (superseded -> offered, told afresh): a
//                   mistyped press, or a press of the wrong label, is undone by pressing the right one
//   the withdraw    withdrawPatchDay (the operator): system:withdrawn; every superseded copy of the label turns withdrawn
//                   too (already resolved system:superseded, so nothing resolves), and the label is never offered again
//   no store on     patchOffersSwitchedOff, from the switch's writer (updateOrgFeatures), on a save that leaves Logistics off
//                   or its last store off: system:switched_off, and the open row goes, so a press after a store is back on
//                   offers the org again (it never decided)
// Each system path resolves FIRST and then moves the row by compare-and-set, so a press or a save that failed half-way is
// finished by the next one: a row still open is found and closed again; nothing resolves twice (only open rows resolve).
//
// THE SECOND PRESS. Per org: a row of this label is inserted when it has none; a `superseded` row of it is offered again by
// compare-and-set; a row still `offered` with no open owed copy (a notify that failed last press) is told; anything else
// (declined, taken, withdrawn) is held. So a press again finishes an org whose notify failed and
// tells none twice. One press runs at a time in this process (the operator's own button): an Offer and a Withdraw share it.
//
// THE BAR. A withdraw is recorded at label level BEFORE any row moves: one row in platform_audit_log (action
// PATCH_WITHDRAW_MARK, target_type 'patch_label', target_id the label), so a label no org still holds open (every org declined
// or took it, or none had it) is barred as surely as one that was open. No migration: the table is the platform's permanent
// operator trail (service-role only, never purged, indexed on (target_type, target_id)), and the help uplift marks itself the
// same way. The mark fails, the withdraw fails and nothing moves; the mark cannot be read, the press is refused (fail closed).
import { supabase, handleSupabaseError, broadcastToOrg, isModuleOn } from './common.js';
import { log as baseLog } from '../log.js';
import { RenderableDenial, PlatformRefusal } from '../errors.js';
import { notify, resolveNotifications } from './notifications.js';
import { listModuleOrgs } from './sweeps/orgGate.js';
import { usersHoldingPermission } from './permissionHolders.js';
import { PATCH_DAY_STORES, PATCH_DAY_STORE_READS, patchDayHolderOpens, patchDayReaches, type PatchDayStore } from '../patchDayReach.js';
import { PATCH_LABEL_MAX } from '../events.js';

const log = baseLog.child({ module: 'db.patchDay' });

export const PATCH_OFFER_SOURCE = 'patch_day_offer';
export const PATCH_OFFER_TYPE = 'patch_day_offer';
/** Generic words: the label is not on the bell (the card shows it to a holder who opens it). */
export const PATCH_OFFER_WORDS = { title: 'A new patch is out', body: 'Decide whether to start a new era for it.' } as const;
export const PATCH_STARTED_WORDS = { title: 'Patch day', body: 'A new era began. Open it to see the day.' } as const;
export const PATCH_DAY_WORDS = {
    label: `Type the patch's name, up to ${PATCH_LABEL_MAX} characters.`,
    withdrawn: 'That patch was withdrawn. It is not offered again.',
    busy: 'An offer or a withdraw is already running. Wait for it to finish.',
    notOpen: 'This offer is no longer open.',
    unreadable: 'The orgs could not be read. Nothing was offered; press again.',
    barUnreadable: 'The withdrawn patches could not be read. Nothing was offered; press again.',
} as const;

/** One page of a cross-org offer read (the operator's acts read every org's open offers, paged to the end). */
const OFFER_PAGE = 500;
const OFFER_PAGES_MAX = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
const eventLink = (eventId: string): string => `?view=event-detail&event=${eventId}`;

/** The label as typed: trimmed, 1 to 40 characters, no markup and no control characters (never cleaned silently). */
export function landPatchLabel(raw: unknown): string {
    const label = typeof raw === 'string' ? raw.trim() : '';
    if (label.length < 1 || label.length > PATCH_LABEL_MAX || CONTROL_RE.test(label) || /[<>]/.test(label)) {
        throw new PlatformRefusal(PATCH_DAY_WORDS.label, { httpStatus: 400, clientCode: 'PATCH_LABEL' });
    }
    return label;
}

/** The label-level record of a withdraw (THE BAR above): one platform_audit_log row per withdraw, read by every press. */
export const PATCH_WITHDRAW_MARK = 'platform:patch_day_withdrawn';
const PATCH_LABEL_TARGET = 'patch_label';

interface OpenOffer { id: string; organization_id: string }

/** Every offer in one state (open by default) across the orgs, narrowed to one label, every label but one, or one org; paged by id to the end. Strict. */
async function openOffers(narrow: { label?: string; notLabel?: string; org?: string; state?: 'offered' | 'superseded' }): Promise<OpenOffer[]> {
    const out: OpenOffer[] = [];
    let after: string | null = null;
    for (let page = 0; page < OFFER_PAGES_MAX; page++) {
        let q = supabase.from('org_events').select('id, organization_id').eq('kind', 'patch_day').eq('offer_state', narrow.state ?? 'offered');
        if (narrow.label !== undefined) q = q.eq('patch_label', narrow.label);
        if (narrow.notLabel !== undefined) q = q.neq('patch_label', narrow.notLabel);
        if (narrow.org !== undefined) q = q.eq('organization_id', narrow.org);
        if (after !== null) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(OFFER_PAGE);
        handleSupabaseError({ error, message: 'Failed to read the open offers' });
        const rows = (data ?? []) as OpenOffer[];
        out.push(...rows);
        if (rows.length < OFFER_PAGE) return out;
        after = rows[rows.length - 1].id;
    }
    throw new Error('openOffers: the listing did not end');
}

/**
 * What a compare-and-set did: `moved` (this act moved the row), `missed` (the row had already moved beside us: an org took or
 * declined it, nothing left to finish) or `failed` (left for the next press). Only a row read back as moved is counted.
 */
type CasOutcome = 'moved' | 'missed' | 'failed';

/** Resolve one offer's owed rows by the system, then move the row by compare-and-set, read back. */
async function closeOffer(offer: OpenOffer, reason: 'superseded' | 'withdrawn', to: 'superseded' | 'withdrawn'): Promise<CasOutcome> {
    try {
        await resolveNotifications({
            organizationId: offer.organization_id, source: PATCH_OFFER_SOURCE, sourceId: offer.id,
            resolvedBy: { by: 'system', reason }, scope: 'group',
        });
        const { data, error } = await supabase.from('org_events').update({ offer_state: to, updated_at: new Date().toISOString() })
            .eq('organization_id', offer.organization_id).eq('id', offer.id).eq('kind', 'patch_day').eq('offer_state', 'offered')
            .select('id');
        handleSupabaseError({ error, message: 'Failed to close the offer' });
        return (data ?? []).length > 0 ? 'moved' : 'missed';
    } catch (err) {
        log.warn('patch day: an open offer was not closed', { organizationId: offer.organization_id, eventId: offer.id, reason, err });
        return 'failed';
    }
}

/** A superseded copy of a withdrawn label turns withdrawn by compare-and-set (its owed rows resolved system:superseded already). */
async function barSuperseded(offer: OpenOffer): Promise<CasOutcome> {
    try {
        const { data, error } = await supabase.from('org_events').update({ offer_state: 'withdrawn', updated_at: new Date().toISOString() })
            .eq('organization_id', offer.organization_id).eq('id', offer.id).eq('kind', 'patch_day').eq('offer_state', 'superseded')
            .select('id');
        handleSupabaseError({ error, message: 'Failed to withdraw the superseded offer' });
        return (data ?? []).length > 0 ? 'moved' : 'missed';
    } catch (err) {
        log.warn('patch day: a superseded offer was not withdrawn', { organizationId: offer.organization_id, eventId: offer.id, err });
        return 'failed';
    }
}

/** Whether the operator withdrew this label: its mark, or (belt and braces) a row of it already withdrawn. A failed read refuses. */
async function labelWithdrawn(label: string): Promise<boolean> {
    const [mark, row] = await Promise.all([
        supabase.from('platform_audit_log').select('id')
            .eq('target_type', PATCH_LABEL_TARGET).eq('target_id', label).eq('action', PATCH_WITHDRAW_MARK).limit(1),
        supabase.from('org_events').select('id').eq('kind', 'patch_day').eq('patch_label', label).eq('offer_state', 'withdrawn').limit(1),
    ]);
    if (mark.error || row.error) {
        log.warn('patch day: the withdrawn labels could not be read', { markCode: mark.error?.code, rowCode: row.error?.code });
        throw new PlatformRefusal(PATCH_DAY_WORDS.barUnreadable, { httpStatus: 503, clientCode: 'PATCH_BAR_UNREADABLE' });
    }
    return (mark.data ?? []).length > 0 || (row.data ?? []).length > 0;
}

/** Whether this offer still has an open owed row anywhere. Strict. */
async function hasOpenCopy(organizationId: string, eventId: string): Promise<boolean> {
    const { data, error } = await supabase.from('notifications').select('id')
        .eq('organization_id', organizationId).eq('source', PATCH_OFFER_SOURCE).eq('source_id', eventId)
        .eq('kind', 'action').is('resolved_at', null).limit(1);
    handleSupabaseError({ error, message: 'Failed to read the open offer rows' });
    return (data ?? []).length > 0;
}

/**
 * A superseded row of the pressed label offered again (it was never decided), by compare-and-set; the offered-at moves to
 * this press. Strict: another label's offer still open here (its supersede failed) refuses it by the one-open-offer index,
 * and the next press finishes it. Returns the row's state after the act.
 */
async function reofferSuperseded(organizationId: string, eventId: string, nowIso: string): Promise<string> {
    const { data, error } = await supabase.from('org_events').update({ offer_state: 'offered', starts_at: nowIso, updated_at: nowIso })
        .eq('organization_id', organizationId).eq('id', eventId).eq('kind', 'patch_day').eq('offer_state', 'superseded')
        .select('id, offer_state').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to offer the patch again' });
    if (data) return (data as { offer_state: string }).offer_state;
    // Moved beside us: read where it stands now.
    const { data: now, error: readErr } = await supabase.from('org_events').select('offer_state')
        .eq('organization_id', organizationId).eq('id', eventId).eq('kind', 'patch_day').maybeSingle();
    handleSupabaseError({ error: readErr, message: 'Failed to read the offer' });
    return (now as { offer_state: string } | null)?.offer_state ?? 'gone';
}

/** This org's row of this label, inserted when it has none. Strict. */
async function offerRow(organizationId: string, label: string, nowIso: string): Promise<{ id: string; offer_state: string }> {
    const read = async () => {
        const { data, error } = await supabase.from('org_events').select('id, offer_state')
            .eq('organization_id', organizationId).eq('kind', 'patch_day').eq('patch_label', label).maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the offer' });
        return data as { id: string; offer_state: string } | null;
    };
    const found = await read();
    if (found) return found;
    const { data, error } = await supabase.from('org_events').insert({
        organization_id: organizationId, kind: 'patch_day', title: `${label} patch day`, starts_at: nowIso, place_label: null,
        audience: 'org', on_public_page: false, patch_label: label, offer_state: 'offered',
    }).select('id, offer_state').single();
    if (error && error.code === '23505') {
        // The same label landed beside us, or another label's offer is still open here (its supersede failed): read again.
        const again = await read();
        if (again) return again;
    }
    handleSupabaseError({ error, message: 'Failed to write the offer' });
    return data as { id: string; offer_state: string };
}

export interface PatchOfferResult { label: string; reached: number; held: number; notReached: number; superseded: number; supersedeLeft: number }

let pressing = false;

/**
 * Patch day reaches an org only while Quartermaster or Warehouse is on (the stores the week after counts; Blueprints
 * alone, or Logistics with no store, has nothing to count). Shared with the switch's writer (lib/db/organizations.ts)
 * and the card (lib/patchDayReach.ts).
 */
export { PATCH_DAY_STORES, patchDayReaches };

/**
 * Who is owed the decision: the org's admin:data:era holders who can open Logistics, i.e. who also hold the read of a store
 * that is on (patchDayHolderOpens: qm:view with Quartermaster on, warehouse:view with Warehouse on), each through
 * usersHoldingPermission (the gate's answer: the ladder, office grants, Clients out by id). A read that fails throws, so
 * nobody is told and a press again finishes the org.
 */
async function holdersWhoOpenLogistics(organizationId: string, storesOn: readonly PatchDayStore[]): Promise<number[]> {
    const era = await usersHoldingPermission(organizationId, 'admin:data:era');
    if (era.saturated) log.warn('patch day: the era holders were cut at the cap', { organizationId });
    if (era.ids.length === 0) return [];
    const readers = new Set<number>();
    for (const store of storesOn) {
        const read = await usersHoldingPermission(organizationId, PATCH_DAY_STORE_READS[store]);
        if (read.saturated) log.warn('patch day: a store\'s readers were cut at the cap', { organizationId, store });
        for (const id of read.ids) readers.add(id);
    }
    return era.ids.filter((id) => patchDayHolderOpens(storesOn, () => readers.has(id)));
}

/**
 * `platform:patch_day_offer` {label} (the operator's alone; the caller owns assertPlatformAdmin). A withdrawn label is
 * refused. Every open offer of another label is superseded first; then, per org with a store on (patchDayReaches: the union of
 * listModuleOrgs over PATCH_DAY_STORES, each store on only with Logistics), the row is
 * written when missing, offered again when superseded (never decided), and told when it is open with no open copy, to the era
 * holders who can open Logistics (holdersWhoOpenLogistics); an org where none can is told nobody and counted not reached, so
 * a press once one can tells it. Answers what it reached and what it did not: a press again finishes the rest and tells
 * nobody twice.
 */
export async function offerPatchDay(rawLabel: unknown, nowMs: number = Date.now()): Promise<PatchOfferResult> {
    const label = landPatchLabel(rawLabel);
    if (pressing) throw new PlatformRefusal(PATCH_DAY_WORDS.busy, { httpStatus: 409, clientCode: 'PATCH_BUSY' });
    pressing = true;
    try {
        if (await labelWithdrawn(label)) throw new PlatformRefusal(PATCH_DAY_WORDS.withdrawn, { httpStatus: 409, clientCode: 'PATCH_WITHDRAWN' });

        const older = await openOffers({ notLabel: label });
        let superseded = 0;
        let supersedeLeft = 0;
        for (const offer of older) {
            const outcome = await closeOffer(offer, 'superseded', 'superseded');
            if (outcome === 'moved') superseded++;
            if (outcome === 'failed') supersedeLeft++;
        }

        let orgs: string[];
        const storesOf = new Map<string, PatchDayStore[]>();
        try {
            // The operator's press reads the orgs for itself, never the sweeps' shared read (lib/db/sweeps/orgSnapshot.ts).
            const perStore = await Promise.all(PATCH_DAY_STORES.map((key) => listModuleOrgs(key, nowMs, { fresh: true })));
            perStore.forEach((ids, i) => {
                for (const id of ids) storesOf.set(id, [...(storesOf.get(id) ?? []), PATCH_DAY_STORES[i]]);
            });
            orgs = [...storesOf.keys()].sort();
        } catch (err) {
            log.warn('patch day: the orgs could not be listed', { err });
            throw new PlatformRefusal(PATCH_DAY_WORDS.unreadable, { httpStatus: 503, clientCode: 'PATCH_ORGS_UNREADABLE' });
        }
        const nowIso = new Date(nowMs).toISOString();
        const result: PatchOfferResult = { label, reached: 0, held: 0, notReached: 0, superseded, supersedeLeft };
        for (const organizationId of orgs) {
            try {
                const row = await offerRow(organizationId, label, nowIso);
                const state = row.offer_state === 'superseded' ? await reofferSuperseded(organizationId, row.id, nowIso) : row.offer_state;
                if (state !== 'offered' || await hasOpenCopy(organizationId, row.id)) { result.held++; continue; }
                const owedBy = await holdersWhoOpenLogistics(organizationId, storesOf.get(organizationId) ?? []);
                if (owedBy.length === 0) { result.notReached++; continue; }
                await notify({
                    organizationId, to: { users: owedBy }, kind: 'action', category: 'work', push: false,
                    source: PATCH_OFFER_SOURCE, sourceId: row.id, type: PATCH_OFFER_TYPE,
                    title: PATCH_OFFER_WORDS.title, body: PATCH_OFFER_WORDS.body, link: 'logistics',
                });
                result.reached++;
            } catch (err) {
                log.warn('patch day: an org was not offered', { organizationId, err });
                result.notReached++;
            }
        }
        return result;
    } finally {
        pressing = false;
    }
}

/**
 * `platform:patch_day_withdraw` {label} (the operator's alone; the caller owns assertPlatformAdmin). Refused while an Offer or
 * another Withdraw runs. The bar is written first (THE BAR: a failed write withdraws nothing); then every open offer of the label
 * closes (system:withdrawn) and every superseded copy turns withdrawn. `withdrawn` counts the rows moved, `left` the rows a
 * press of Withdraw again finishes; the label is barred either way.
 */
export async function withdrawPatchDay(rawLabel: unknown, actorUid: string): Promise<{ label: string; withdrawn: number; left: number }> {
    const label = landPatchLabel(rawLabel);
    if (typeof actorUid !== 'string' || actorUid.length === 0) throw new Error('withdrawPatchDay: an actor is required');
    if (pressing) throw new PlatformRefusal(PATCH_DAY_WORDS.busy, { httpStatus: 409, clientCode: 'PATCH_BUSY' });
    pressing = true;
    try {
        const { error: markErr } = await supabase.from('platform_audit_log').insert({
            actor_uid: actorUid, action: PATCH_WITHDRAW_MARK, target_type: PATCH_LABEL_TARGET, target_id: label,
            summary: `Barred patch day ${label}`,
        });
        handleSupabaseError({ error: markErr, message: 'Failed to record the withdraw' });
        const open = await openOffers({ label });
        const parked = await openOffers({ label, state: 'superseded' });
        // Counted from what each compare-and-set read back: a row an org took or declined meanwhile is neither withdrawn nor left.
        let withdrawn = 0;
        let left = 0;
        const tally = (outcome: CasOutcome): void => {
            if (outcome === 'moved') withdrawn++;
            if (outcome === 'failed') left++;
        };
        for (const offer of open) tally(await closeOffer(offer, 'withdrawn', 'withdrawn'));
        for (const offer of parked) tally(await barSuperseded(offer));
        return { label, withdrawn, left };
    } finally {
        pressing = false;
    }
}

/** `logistics:patch_decline` {eventId}: Not this patch. The org's open offer, by id, org-scoped; remembered (declined). */
export async function declinePatchOffer(organizationId: string, actorUserId: number, input: { eventId?: unknown }): Promise<{ eventId: string }> {
    if (!organizationId) throw new Error('declinePatchOffer: organizationId is required');
    const eventId = input.eventId;
    const notOpen = () => new RenderableDenial(PATCH_DAY_WORDS.notOpen, {
        auditEvent: 'logistics.patch.not_open', clientCode: 'PATCH_NOT_OPEN', httpStatus: 409, fields: { organizationId },
    });
    if (typeof eventId !== 'string' || !UUID_RE.test(eventId)) throw notOpen();
    const { data: row, error } = await supabase.from('org_events').select('id')
        .eq('organization_id', organizationId).eq('id', eventId).eq('kind', 'patch_day').eq('offer_state', 'offered').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the offer' });
    if (!row) throw notOpen();
    await resolveNotifications({
        organizationId, source: PATCH_OFFER_SOURCE, sourceId: eventId, resolvedBy: { by: 'user', userId: actorUserId }, scope: 'group',
    });
    const { data: moved, error: moveErr } = await supabase.from('org_events')
        .update({ offer_state: 'declined', updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId).eq('id', eventId).eq('kind', 'patch_day').eq('offer_state', 'offered')
        .select('id').maybeSingle();
    handleSupabaseError({ error: moveErr, message: 'Failed to decline the offer' });
    if (!moved) throw notOpen();
    return { eventId };
}

/**
 * Start the era, by EITHER door: called by the logistics:start_era handler after the era began. The org's one open offer
 * (if any) is taken by that era, its owed row resolved by the member, and the org told the patch day is an event (fyi,
 * org_business, bell only, operations:view; Clients left out). The signal and the bell only while Operations is on: the
 * event's read is behind that switch, so with it off the bell would open a refusal (the row is taken either way). Never
 * fails the era: the handler logs a throw.
 */
export async function takePatchOfferForEra(organizationId: string, actorUserId: number, eraId: number): Promise<string | null> {
    if (!organizationId) throw new Error('takePatchOfferForEra: organizationId is required');
    const { data: row, error } = await supabase.from('org_events').select('id')
        .eq('organization_id', organizationId).eq('kind', 'patch_day').eq('offer_state', 'offered').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the open offer' });
    if (!row) return null;
    const eventId = (row as { id: string }).id;
    await resolveNotifications({
        organizationId, source: PATCH_OFFER_SOURCE, sourceId: eventId, resolvedBy: { by: 'user', userId: actorUserId }, scope: 'group',
    });
    const nowIso = new Date().toISOString();
    const { data: moved, error: moveErr } = await supabase.from('org_events')
        .update({ offer_state: 'taken', era_id: eraId, starts_at: nowIso, updated_at: nowIso })
        .eq('organization_id', organizationId).eq('id', eventId).eq('kind', 'patch_day').eq('offer_state', 'offered')
        .select('id').maybeSingle();
    handleSupabaseError({ error: moveErr, message: 'Failed to take the offer' });
    if (!moved) return null;
    if (!(await isModuleOn(organizationId, 'operations'))) return eventId;
    broadcastToOrg(organizationId, 'event_update', { eventId });
    await signalNeighbourPatchDay(organizationId, [eventId]);
    await notify({
        organizationId, to: { permission: 'operations:view' }, kind: 'fyi', category: 'org_business', push: false,
        source: 'event', sourceId: eventId, type: 'event', title: PATCH_STARTED_WORDS.title, body: PATCH_STARTED_WORDS.body,
        link: eventLink(eventId), excludeUserIds: [actorUserId],
    });
    return eventId;
}

/** logistics:undo_era: the taken row turns declined with no era, and tells nobody; signals only while Operations is on. */
export async function undoPatchTake(organizationId: string, eraId: number): Promise<void> {
    if (!organizationId) throw new Error('undoPatchTake: organizationId is required');
    const { data, error } = await supabase.from('org_events')
        .update({ offer_state: 'declined', era_id: null, updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId).eq('kind', 'patch_day').eq('era_id', eraId).eq('offer_state', 'taken')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to undo the patch day' });
    const rows = (data ?? []) as Array<{ id: string }>;
    if (rows.length === 0 || !(await isModuleOn(organizationId, 'operations'))) return;
    for (const r of rows) broadcastToOrg(organizationId, 'event_update', { eventId: r.id });
    await signalNeighbourPatchDay(organizationId, rows.map((r) => r.id));
}

/**
 * The org's newest other taken patch day, signalled too (id-ful, as every event signal): a take hands "The week after" on from
 * that page, an undo hands it back, and its open page reads again either way (only the newest era's patch day has the section).
 * A failed read is logged; the take or undo stands.
 */
async function signalNeighbourPatchDay(organizationId: string, exceptIds: readonly string[]): Promise<void> {
    try {
        const { data, error } = await supabase.from('org_events').select('id')
            .eq('organization_id', organizationId).eq('kind', 'patch_day').eq('offer_state', 'taken')
            .order('starts_at', { ascending: false }).limit(exceptIds.length + 1);
        if (error) throw new Error(error.message);
        const next = ((data ?? []) as Array<{ id: string }>).map((r) => r.id).find((id) => !exceptIds.includes(id));
        if (next) broadcastToOrg(organizationId, 'event_update', { eventId: next });
    } catch (err) {
        log.warn('patch day: the page before could not be signalled', { organizationId, err });
    }
}

/**
 * Logistics or its last store switched off (updateOrgFeatures, on every save touching them that leaves no store on): the
 * org's open offer is withdrawn, its owed
 * row resolved first (system:switched_off), then the row goes by compare-and-set. Never throws: a failure is logged and the
 * next save that leaves it off finishes it.
 */
export async function patchOffersSwitchedOff(organizationId: string): Promise<number> {
    if (!organizationId) throw new Error('patchOffersSwitchedOff: organizationId is required');
    let closed = 0;
    try {
        const open = await openOffers({ org: organizationId });
        for (const offer of open) {
            await resolveNotifications({
                organizationId, source: PATCH_OFFER_SOURCE, sourceId: offer.id, resolvedBy: { by: 'system', reason: 'switched_off' }, scope: 'group',
            });
            const { error } = await supabase.from('org_events').delete()
                .eq('organization_id', organizationId).eq('id', offer.id).eq('kind', 'patch_day').eq('offer_state', 'offered');
            handleSupabaseError({ error, message: 'Failed to withdraw the offer' });
            closed++;
        }
    } catch (err) {
        log.warn('patch day: an open offer was not withdrawn when Logistics went off', { organizationId, err });
    }
    return closed;
}

/** The `patch_offer` subset: the org's open offer for the card, or null. Strict: a failed read throws. */
export async function readPatchOffer(organizationId: string): Promise<{ offer: { eventId: string; patchLabel: string; offeredAt: string } | null }> {
    if (!organizationId) throw new Error('readPatchOffer: organizationId is required');
    const { data, error } = await supabase.from('org_events').select('id, patch_label, starts_at')
        .eq('organization_id', organizationId).eq('kind', 'patch_day').eq('offer_state', 'offered').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the offer' });
    const r = data as { id: string; patch_label: string; starts_at: string } | null;
    return { offer: r ? { eventId: r.id, patchLabel: r.patch_label, offeredAt: r.starts_at } : null };
}
