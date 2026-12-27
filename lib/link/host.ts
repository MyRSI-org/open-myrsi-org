// Our operations with partners on them: who is asked, what each one is sent and when, and the answers their people give.
import type { HydratedOperation } from '../../types.js';
import { getFullOperationDetails } from '../db/ops.js';
import { projectOperationTexts } from '../db/opTextLinks.js';
import { stripHtmlSingleLine } from '../textSanitize.js';
import { nameFrom, nameOf, theirNameOf } from './names.js';
import { ORG, callPartner, handleSupabaseError, log, nowIso, operationsChanged, reach, refuse, supabase, withinTime, type Line, type PartnerAnswer } from './store.js';
import { cancelSettle, currentPace, didNotAnswer, answered, mayCall, settle } from './state.js';
import { channelsOf, partnerIdOf, type CallingPartner } from './partners.js';
import { ourCeiling } from './share.js';
import { shownPeople } from './people.js';
import { Malformed, answerOf, snapshotOf, type GuestRow } from './projection.js';
import type { OpChange } from './opChanged.js';
import type { LinkOpGuest } from './types.js';
import { ALLY_LIMITS } from '../allyLink.js';
import { allyRow, isMyrsi } from '../myrsiAlly/store.js';
import { markOperations, onMyrsi } from '../myrsiAlly/soon.js';
import { readersOfOurs } from '../myrsiAlly/people.js';

/** One partner's people on one operation. */
export const GUESTS_MAX = 200;
/** Thrown on a call that is not this partner's to make. Its caller is told `forbidden` and no more. */
export class NotTheirs extends Error { constructor() { super('forbidden'); this.name = 'NotTheirs'; } }

export type Held = 'pin' | 'marker' | 'clearance' | 'draft';
const HELD_WORDS: Record<Held, string> = {
    pin: 'A PIN operation is never shared.', marker: 'A marker on this operation keeps it here.',
    clearance: 'This operation is above what this partner may see.', draft: 'Sent once the operation is scheduled.',
};

interface Link { peer_id: string; accepted: boolean; invited_at: string; accepted_at: string | null }
interface PartnerRow { id: string; base_url: string; channels: unknown; outbound_max_clearance: number | null; sync_health: string | null; status: string; label: string; peer_org_name: string | null }

const linksOf = async (opId: string): Promise<Link[]> => {
    const { data, error } = await supabase.from('operation_federated_orgs').select('peer_id, accepted, invited_at, accepted_at').eq('organization_id', ORG).eq('operation_id', opId).order('invited_at', { ascending: true }).limit(200);
    handleSupabaseError({ error, message: 'The partners on this operation could not be read' });
    return (data ?? []) as Link[];
};
const partnersOf = async (ids: readonly string[]): Promise<Map<string, PartnerRow>> => {
    if (ids.length === 0) return new Map();
    const { data, error } = await supabase.from('alliance_peers').select('id, base_url, channels, outbound_max_clearance, sync_health, status, label, peer_org_name').eq('organization_id', ORG).in('id', [...ids]).limit(ids.length);
    handleSupabaseError({ error, message: 'The partners could not be read' });
    return new Map(((data ?? []) as PartnerRow[]).map((p) => [p.id, p]));
};
const takesOperations = (p: PartnerRow | undefined): p is PartnerRow => p?.status === 'Active' && channelsOf(p.channels).operations === true;

/** Whether a marker on it keeps it in the organisation. A failed read is a yes. */
async function markedToStay(opId: string): Promise<boolean> {
    const { data, error } = await supabase.from('operation_limiting_markers').select('marker:security_limiting_markers(sync_restricted)').eq('operation_id', opId).limit(500);
    if (error || !data) return true;
    return (data as unknown as Array<{ marker: { sync_restricted: boolean | null } | Array<{ sync_restricted: boolean | null }> | null }>)
        .some((r) => (Array.isArray(r.marker) ? r.marker[0] : r.marker)?.sync_restricted !== false);
}

type Ready = { op: HydratedOperation; stays: boolean; ceiling: number };
async function readied(opId: string): Promise<Ready | null> {
    // No viewer: the whole record, for this file alone. The projection below decides what of it leaves
    const op = await getFullOperationDetails(opId, ORG) as HydratedOperation | null;
    if (!op) return null;
    const [stays, ceiling] = await Promise.all([markedToStay(opId), ourCeiling()]);
    // Links in the text as somebody outside reads them
    await projectOperationTexts(null, [op]);
    return { op, stays, ceiling };
}

/** Why this partner is not sent the operation as it stands, or null when it is. */
export function heldFrom(op: Pick<HydratedOperation, 'isSpecial' | 'clearanceLevel' | 'status'>, stays: boolean, ceiling: number, partner: Pick<PartnerRow, 'outbound_max_clearance'>, accepted: boolean): Held | null {
    if (op.isSpecial) return 'pin';
    if (stays) return 'marker';
    if ((op.clearanceLevel ?? 0) > Math.min(ceiling, partner.outbound_max_clearance ?? 0)) return 'clearance';
    // A draft is for whoever is already on it
    return op.status === 'Planning' && !accepted ? 'draft' : null;
}

/** An org on myrsi.org is never sent a draft: it knows no such state. */
const seesDraft = (partner: PartnerRow, accepted: boolean): boolean => accepted && !isMyrsi(partner);

async function snapshotFor(r: Ready, partner: PartnerRow, link: Link, named?: (ids: number[]) => void): Promise<Record<string, unknown> | null> {
    if (heldFrom(r.op, r.stays, r.ceiling, partner, seesDraft(partner, link.accepted))) return null;
    const ids = [r.op.ownerId, ...(r.op.participants ?? []).map((p) => p.userId)];
    // An org on myrsi.org is told of nobody who may not read it here
    const people = isMyrsi(partner) ? await readersOfOurs(r.op, ids) : await shownPeople(ids);
    named?.([...people.keys()]);
    return snapshotOf(r.op, people, { accepted: link.accepted, invitedAt: link.invited_at, acceptedAt: link.accepted_at, guests: isMyrsi(partner) ? [] : await guestRows(r.op.id, partner.id) });
}

const GUEST_COLS = 'operation_id, peer_id, remote_user_handle, display_name, role, ship_text, rsvp_status, is_ready, updated_at';
async function guestRows(opId: string, partnerId?: string): Promise<GuestRow[]> {
    let q = supabase.from('operation_allied_participants').select(GUEST_COLS).eq('organization_id', ORG).eq('operation_id', opId);
    if (partnerId) q = q.eq('peer_id', partnerId);
    const { data, error } = await q.order('display_name', { ascending: true }).order('remote_user_handle', { ascending: true }).limit(1000);
    handleSupabaseError({ error, message: 'The partners\' people could not be read' });
    return (data ?? []) as GuestRow[];
}

// ── The version every partner's copy is held against ───────────────────────────────────────────────────────────────────

async function versionNow(opId: string): Promise<number | null> {
    const { data, error } = await supabase.from('operations').select('joint_version').eq('organization_id', ORG).eq('id', opId).maybeSingle();
    handleSupabaseError({ error, message: 'The operation could not be read' });
    return data ? Number(data.joint_version) || 0 : null;
}
/** One up. Two writers at once each get their own number: a number used twice would leave a partner on the older copy. */
export async function bump(opId: string): Promise<number> {
    for (let i = 0; i < 8; i += 1) {
        const now = await versionNow(opId);
        if (now === null) return 0;
        const { data, error } = await supabase.from('operations').update({ joint_version: now + 1 }).eq('organization_id', ORG).eq('id', opId).eq('joint_version', now).select('id');
        handleSupabaseError({ error, message: 'The operation\'s version was not moved' });
        if ((data ?? []).length > 0) return now + 1;
    }
    throw new Error('The operation\'s version could not be moved.');
}

// ── Asking and taking back ─────────────────────────────────────────────────────────────────────────────────────────────

export const NOT_ON_WORDS = 'This partner is not switched on for joint operations.';

export async function inviteToOperation(opId: string, rawPartner: unknown): Promise<void> {
    const partnerId = partnerIdOf(rawPartner);
    const partner = (await partnersOf([partnerId])).get(partnerId);
    if (!takesOperations(partner)) throw refuse(NOT_ON_WORDS, 'link.invite.refused', { operationId: opId, partnerId }, 409);
    if (isMyrsi(partner)) await roomOnMyrsi(opId, partner);
    const r = await readied(opId);
    if (!r) throw refuse('That operation is no longer here.', 'authz.not_found.denied', { operationId: opId }, 404);
    if (r.op.status === 'Concluded') throw refuse('This operation has ended.', 'link.invite.refused', { operationId: opId }, 409);
    const held = heldFrom(r.op, r.stays, r.ceiling, partner, false);
    if (held && held !== 'draft') throw refuse(HELD_WORDS[held], 'link.invite.refused', { operationId: opId, partnerId }, 409);
    const { data, error } = await supabase.from('operation_federated_orgs').upsert({ organization_id: ORG, operation_id: opId, peer_id: partnerId }, { onConflict: 'operation_id,peer_id', ignoreDuplicates: true }).select('peer_id');
    handleSupabaseError({ error, message: 'The partner was not asked' });
    if ((data ?? []).length === 0) throw refuse('This partner is already on this operation.', 'link.invite.refused', { operationId: opId, partnerId }, 409);
    const { error: joint } = await supabase.from('operations').update({ is_joint: true }).eq('organization_id', ORG).eq('id', opId);
    handleSupabaseError({ error: joint, message: 'The operation was not marked as joint' });
    await bump(opId);
    if (!held) await sendInvite(opId, r, partner);
    operationsChanged();
}

export const HELD_ALLY_WORDS = 'Nothing is shared with this ally until you resume it.';
/** What an org on myrsi.org takes: operations while both share them, and as many as one list holds. */
async function roomOnMyrsi(opId: string, partner: PartnerRow): Promise<void> {
    const no = (words: string) => refuse(words, 'link.invite.refused', { operationId: opId, partnerId: partner.id }, 409);
    const ally = await allyRow(partner.id);
    if (ally?.their_share?.operations !== true) throw no(NOT_ON_WORDS);
    if (ally.held_why !== null) throw no(HELD_ALLY_WORDS);
    if ((await sharedWith(partner)).filter((o) => !o.done).length >= ALLY_LIMITS.ops) throw no(`No more than ${ALLY_LIMITS.ops} open operations with one ally on myrsi.org.`);
}

async function sendInvite(opId: string, r: Ready, partner: PartnerRow): Promise<void> {
    if (isMyrsi(partner)) return markOperations(partner.id, opId);
    try {
        const version = await versionNow(opId);
        const snapshot = await snapshotFor(r, partner, { peer_id: partner.id, accepted: false, invited_at: nowIso(), accepted_at: null });
        if (!snapshot || version === null) return;
        const res = await callPartner(partner.id, '/api/alliance/op-mirror/invite', { method: 'POST', body: { v: 1, op_id: opId, version, snapshot } });
        if (res) await answered(partner.id);
    } catch (err) {
        // The partner finds it in our list at its next round
        log.warn('an invitation did not reach a partner', { operationId: opId, partnerId: partner.id, kind: err instanceof Error ? err.name : typeof err });
        await didNotAnswer(partner.id);
    }
}

const revokeCall = (opId: string) => ({ method: 'POST', body: { v: 1, op_id: opId } });
const REVOKE_PATH = '/api/alliance/op-mirror/revoke';
/** What an act waits for a partner in all: one that is dead must not hold it. */
const TELLING_MS = 6000;

/**
 * Tells a partner that operations are taken back, a few at a time and never longer than `TELLING_MS` in all. A server of this edition
 * that missed it finds the operation gone from our list, or hides it once we refuse it.
 */
async function tellTakenBack(partnerId: string, opIds: readonly string[], call: (opId: string) => Promise<PartnerAnswer | null>): Promise<void> {
    if (opIds.length === 0) return;
    const queue = [...opIds];
    let told = 0;
    let over = false;
    const worker = async (): Promise<void> => {
        for (let opId = queue.shift(); opId !== undefined && !over; opId = queue.shift()) {
            const res = await call(opId).catch(() => null);
            // No line, or too many calls in this minute: the rest would fare no better
            if (!res || res.status === 429) { over = true; return; }
            if (res.ok) told += 1;
        }
    };
    await withinTime(TELLING_MS, Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker)));
    over = true;
    if (told < opIds.length) log.warn('a partner was not told of every operation we took back', { partnerId, told, of: opIds.length });
}
async function tellPaired(partnerId: string, opIds: readonly string[]): Promise<void> {
    // The list says it: what is not on it is gone
    if (opIds.length > 0 && await onMyrsi(partnerId)) return markOperations(partnerId, null);
    await tellTakenBack(partnerId, opIds, (opId) => callPartner(partnerId, REVOKE_PATH, revokeCall(opId)));
}
/** The same over a line kept from before the partnership ended. */
export const tellParted = (partnerId: string, opIds: readonly string[], line: Line | null): Promise<void> =>
    line ? tellTakenBack(partnerId, opIds, (opId) => reach(line.origin, REVOKE_PATH, { ...revokeCall(opId), key: line.key })) : Promise.resolve();

/** The operations a partner is on, the newest first. */
export async function operationsWith(partnerId: string): Promise<Array<{ operation_id: string; accepted: boolean }>> {
    const { data, error } = await supabase.from('operation_federated_orgs').select('operation_id, accepted').eq('organization_id', ORG).eq('peer_id', partnerId).order('id', { ascending: false }).limit(1000);
    handleSupabaseError({ error, message: 'The partner\'s operations could not be read' });
    return (data ?? []) as Array<{ operation_id: string; accepted: boolean }>;
}

/** Takes the operation back from a partner, with everybody it sent. */
export async function takeBack(opId: string, rawPartner: unknown): Promise<void> {
    const partnerId = partnerIdOf(rawPartner);
    await dropPlace(opId, partnerId);
    await tellPaired(partnerId, [opId]);
    operationsChanged();
}
async function dropPlace(opId: string, partnerId: string): Promise<void> {
    const { error } = await supabase.from('operation_federated_orgs').delete().eq('organization_id', ORG).eq('operation_id', opId).eq('peer_id', partnerId);
    handleSupabaseError({ error, message: 'The partner was not removed' });
    const { error: peopleError } = await supabase.from('operation_allied_participants').delete().eq('organization_id', ORG).eq('operation_id', opId).eq('peer_id', partnerId);
    handleSupabaseError({ error: peopleError, message: 'The partner\'s people were not removed' });
}

/** A ceiling came down: what this partner may no longer see is taken back now, not at the next change. */
export async function takeBackAboveCeiling(partnerId: string): Promise<void> {
    const partner = (await partnersOf([partnerId])).get(partnerId);
    const back: string[] = [];
    for (const row of await operationsWith(partnerId)) {
        const r = await readied(row.operation_id);
        const held = r && partner ? heldFrom(r.op, r.stays, r.ceiling, partner, seesDraft(partner, row.accepted)) : 'clearance';
        if (!held || held === 'draft') continue;
        await dropPlace(row.operation_id, partnerId);
        back.push(row.operation_id);
    }
    await tellPaired(partnerId, back);
    if (back.length > 0) operationsChanged();
}

/** Joint operations are switched off for this partner: it is told so now. Its place on each stays, and counts again if they are switched on. */
export async function operationsSwitchedOff(partnerId: string): Promise<void> {
    await tellPaired(partnerId, (await operationsWith(partnerId)).map((o) => o.operation_id));
    operationsChanged();
}

/** The org's own ceiling changed (the Intelligence sharing settings): every partner's operations are looked at again. */
export async function ourCeilingChanged(): Promise<void> {
    const { data, error } = await supabase.from('alliance_peers').select('id').eq('organization_id', ORG).eq('status', 'Active').order('id', { ascending: true }).limit(400);
    handleSupabaseError({ error, message: 'The partners could not be read' });
    await Promise.all((data ?? []).map((p) => takeBackAboveCeiling(String(p.id)).catch((err: unknown) =>
        log.warn('a partner\'s operations were not looked at again', { partnerId: String(p.id), kind: err instanceof Error ? err.name : typeof err }))));
}

/** We parted from a partner: it is on none of our operations. */
export async function clearPartner(partnerId: string): Promise<void> {
    for (const table of ['operation_federated_orgs', 'operation_allied_participants'] as const) {
        const { error } = await supabase.from(table).delete().eq('organization_id', ORG).eq('peer_id', partnerId);
        handleSupabaseError({ error, message: 'The partner was not taken off the operations' });
    }
    operationsChanged();
}

// ── Sending changes ────────────────────────────────────────────────────────────────────────────────────────────────────

type Push = 'status_change' | 'alert' | 'cancel' | 'full';
/** Changes of one operation go to myrsi.org together. */
const ALLY_PUSH_MS = 5_000;

/**
 * The operation as it stands to every partner that accepted. A partner that is down is left out: it asks for what it missed when it
 * is back. A full push past a partner's budget is tried again a little later; the others always go.
 */
export async function pushToPartners(opId: string, event: Push): Promise<void> {
    const must = event !== 'full';
    if (must) cancelSettle(`op:${opId}`);
    const all = await linksOf(opId);
    if (all.length === 0) return;
    const partners = await partnersOf(all.map((l) => l.peer_id));
    // Those on myrsi.org are told by their next call, asked and accepted alike
    for (const p of partners.values()) if (isMyrsi(p) && takesOperations(p)) await markOperations(p.id, event === 'cancel' ? null : opId, must ? 0 : ALLY_PUSH_MS);
    const links = all.filter((l) => l.accepted && !isMyrsi(partners.get(l.peer_id) ?? {}));
    if (links.length === 0) return;
    // The version first: a change saved while the operation is read raises it again
    const version = await versionNow(opId);
    const r = event === 'cancel' ? null : await readied(opId);
    if (version === null || (event !== 'cancel' && !r)) return;
    let waits = false;
    await Promise.all(links.map(async (link) => {
        const partner = partners.get(link.peer_id);
        if (!takesOperations(partner) || partner.sync_health === 'down') return;
        if (!mayCall(partner.id, must)) { waits = true; return; }
        const snapshot = r ? await snapshotFor(r, partner, link) : null;
        try {
            const res = await callPartner(partner.id, '/api/alliance/op-mirror/push', { method: 'POST', body: { v: 1, op_id: opId, version, event, snapshot } });
            if (res) await answered(partner.id);
        } catch (err) {
            log.warn('a change did not reach a partner', { operationId: opId, partnerId: partner.id, event, kind: err instanceof Error ? err.name : typeof err });
            await didNotAnswer(partner.id);
        }
    }));
    if (waits && event === 'full') pushSoon(opId, 10_000);
}
const pushSoon = (opId: string, delay = currentPace().pushDebounceMs, raise = false): void =>
    settle(`op:${opId}`, delay, async () => { if (raise) await bump(opId); await pushToPartners(opId, 'full'); });

/** What an operation's changes mean for partners. Most operations have none: one small read. */
export async function operationChanged(opId: string, change: OpChange): Promise<void> {
    try {
        const links = await linksOf(opId);
        if (links.length === 0) return;
        if (change === 'gone') return await pushToPartners(opId, 'cancel');
        // Marks on the board come many a second: one version for the lot
        if (change === 'board') return pushSoon(opId, undefined, true);
        await bump(opId);
        if (change === 'change') return pushSoon(opId);
        await pushToPartners(opId, change === 'alert' ? 'alert' : 'status_change');
        if (change !== 'status' || links.every((l) => l.accepted)) return;
        // A draft has opened: whoever was asked while it was one hears of it now
        const r = await readied(opId);
        const partners = await partnersOf(links.map((l) => l.peer_id));
        for (const l of links.filter((x) => !x.accepted)) {
            const partner = partners.get(l.peer_id);
            if (r && takesOperations(partner) && !isMyrsi(partner) && !heldFrom(r.op, r.stays, r.ceiling, partner, false)) await sendInvite(opId, r, partner);
        }
    } catch (err) {
        log.warn('a change was not offered to partners', { operationId: opId, change, kind: err instanceof Error ? err.name : typeof err });
    }
}

// ── What a partner asks for ────────────────────────────────────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function operationIdOf(raw: unknown): string {
    if (typeof raw !== 'string' || !UUID.test(raw)) throw new Malformed();
    return raw.toLowerCase();
}

/** The partner's own place on this operation, with its switch still on. Anything else is not theirs. */
async function placeOf(opId: string, partner: CallingPartner): Promise<Link> {
    if (partner.channels.operations !== true) throw new NotTheirs();
    const { data, error } = await supabase.from('operation_federated_orgs').select('peer_id, accepted, invited_at, accepted_at')
        .eq('organization_id', ORG).eq('operation_id', opId).eq('peer_id', partner.id).maybeSingle();
    handleSupabaseError({ error, message: 'The partner\'s place could not be read' });
    if (!data) throw new NotTheirs();
    return data as Link;
}
const asRow = (p: CallingPartner): PartnerRow => ({ id: p.id, base_url: '', channels: p.channels, outbound_max_clearance: p.outboundMaxClearance, sync_health: null, status: 'Active', label: '', peer_org_name: null });

export async function operationFor(rawId: unknown, partner: CallingPartner, since?: number): Promise<Record<string, unknown>> {
    const opId = operationIdOf(rawId);
    const link = await placeOf(opId, partner);
    const version = await versionNow(opId);
    if (version === null) throw new NotTheirs();
    if (since !== undefined && version <= since) return { unchanged: true };
    const r = await readied(opId);
    return { v: 1, op_id: opId, version, snapshot: r ? await snapshotFor(r, asRow(partner), link) : null };
}

interface SharedOp { id: string; version: number; accepted: boolean; done: boolean }
/** Every operation this partner is on and is sent as it stands, the newest invitation first. */
async function sharedWith(partner: PartnerRow): Promise<SharedOp[]> {
    const out: SharedOp[] = [];
    const { data, error } = await supabase.from('operation_federated_orgs')
        .select('operation_id, accepted, operation:operations!inner(joint_version, clearance_level, is_special, status, limiting_markers:operation_limiting_markers(marker:security_limiting_markers(sync_restricted)))')
        .eq('organization_id', ORG).eq('peer_id', partner.id).order('id', { ascending: false }).limit(1000);
    handleSupabaseError({ error, message: 'The partner\'s operations could not be read' });
    const ceiling = await ourCeiling();
    type Embedded = { joint_version: number | null; clearance_level: number | null; is_special: boolean | null; status: string; limiting_markers: Array<{ marker: { sync_restricted: boolean | null } | null }> | null };
    for (const row of (data ?? []) as unknown as Array<{ operation_id: string; accepted: boolean; operation: Embedded | Embedded[] }>) {
        const op = Array.isArray(row.operation) ? row.operation[0] : row.operation;
        if (!op) continue;
        const stays = (op.limiting_markers ?? []).some((m) => m.marker?.sync_restricted !== false);
        const held = heldFrom({ isSpecial: op.is_special === true, clearanceLevel: op.clearance_level ?? 0, status: op.status as HydratedOperation['status'] }, stays, ceiling, partner, seesDraft(partner, row.accepted));
        if (!held) out.push({ id: row.operation_id, version: op.joint_version ?? 0, accepted: row.accepted, done: op.status === 'Concluded' });
    }
    return out;
}
/** Everything this partner is on, in one answer: it finds what it missed by comparing. */
export async function manifestFor(partner: CallingPartner): Promise<{ v: 1; fetchedAt: string; accepted: Record<string, number>; invited: string[] }> {
    const out = { v: 1 as const, fetchedAt: nowIso(), accepted: {} as Record<string, number>, invited: [] as string[] };
    if (partner.channels.operations !== true) return out;
    for (const o of await sharedWith(asRow(partner))) if (o.accepted) out.accepted[o.id] = o.version; else out.invited.push(o.id);
    return out;
}
/** The same for an org on myrsi.org, with one plan as it is sent. */
type AllyPartner = Pick<PartnerRow, 'id' | 'channels' | 'outbound_max_clearance'>;
const asAlly = (p: AllyPartner): PartnerRow => ({ ...p, base_url: 'myrsi:', sync_health: null, status: 'Active', label: '', peer_org_name: null });
export async function listForAlly(p: AllyPartner): Promise<Array<{ op: string; version: number }>> {
    if (channelsOf(p.channels).operations !== true) return [];
    const all = await sharedWith(asAlly(p));
    return [...all.filter((o) => !o.done), ...all.filter((o) => o.done)].slice(0, ALLY_LIMITS.ops).map((o) => ({ op: o.id.toLowerCase(), version: Math.max(1, o.version) }));
}
/** `names`: the members of ours it names. */
export async function planForAlly(rawId: string, p: AllyPartner): Promise<{ version: number; snapshot: Record<string, unknown>; names: number[] } | null> {
    try {
        const opId = operationIdOf(rawId);
        const link = await placeOf(opId, callerOf(p));
        // The version first: a change saved while the operation is read raises it again
        const version = await versionNow(opId);
        const r = version === null ? null : await readied(opId);
        let names: number[] = [];
        const snapshot = r && await snapshotFor(r, asAlly(p), link, (ids) => { names = ids; });
        return snapshot && version !== null ? { version: Math.max(1, version), snapshot, names } : null;
    } catch (err) {
        if (err instanceof NotTheirs || err instanceof Malformed) return null;
        throw err;
    }
}
export const callerOf = (p: AllyPartner): CallingPartner => ({ id: p.id, channels: channelsOf(p.channels), outboundMaxClearance: p.outbound_max_clearance ?? 0 });

/** Their people on an operation of ours: the whole list, in place of the one before. The same list again changes nothing. */
export async function peopleOfAlly(rawId: string, partner: CallingPartner, people: ReadonlyArray<{ ref: string; name: string; ship: string | null; answer: string; ready: boolean }>): Promise<void> {
    const opId = operationIdOf(rawId);
    if (!(await placeOf(opId, partner)).accepted) throw new NotTheirs();
    const had = new Map((await guestRows(opId, partner.id)).map((g) => [g.remote_user_handle, g]));
    const said = people.slice(0, GUESTS_MAX).map((p) => ({ remote_user_handle: p.ref, display_name: nameFrom(p.name) || null, ship_text: stripHtmlSingleLine(p.ship, 200) || null, rsvp_status: answerOf(p.answer), is_ready: p.ready }));
    const changed = said.filter((s) => { const g = had.get(s.remote_user_handle); return !g || g.display_name !== s.display_name || g.ship_text !== s.ship_text || g.rsvp_status !== s.rsvp_status || g.is_ready !== s.is_ready; });
    const names = new Set(said.map((s) => s.remote_user_handle));
    const left = [...had.keys()].filter((ref) => !names.has(ref));
    if (changed.length + left.length === 0) return;
    if (changed.length > 0) {
        const { error } = await supabase.from('operation_allied_participants').upsert(changed.map((s) => ({ organization_id: ORG, operation_id: opId, peer_id: partner.id, avatar_url: null, role: null, updated_at: nowIso(), ...s })), { onConflict: 'operation_id,peer_id,remote_user_handle' });
        handleSupabaseError({ error, message: 'Their people were not saved' });
    }
    for (let i = 0; i < left.length; i += 50) {
        const { error } = await supabase.from('operation_allied_participants').delete().eq('organization_id', ORG).eq('operation_id', opId).eq('peer_id', partner.id).in('remote_user_handle', left.slice(i, i + 50));
        handleSupabaseError({ error, message: 'Their people were not taken off' });
    }
    operationsChanged();
}

export async function acceptedBy(rawId: unknown, partner: CallingPartner): Promise<Record<string, unknown>> {
    const opId = operationIdOf(rawId);
    const link = await placeOf(opId, partner);
    if (!link.accepted) {
        // A yes only to what it is sent as it stands: one held back since it was asked is not there to say yes to
        const r = await readied(opId);
        if (!r || heldFrom(r.op, r.stays, r.ceiling, asRow(partner), false)) throw new NotTheirs();
        const { data, error } = await supabase.from('operation_federated_orgs').update({ accepted: true, accepted_at: nowIso() })
            .eq('organization_id', ORG).eq('operation_id', opId).eq('peer_id', partner.id).select('peer_id');
        handleSupabaseError({ error, message: 'The answer was not saved' });
        if ((data ?? []).length === 0) throw new NotTheirs();
        operationsChanged();
    }
    return operationFor(opId, partner);
}

export async function declinedBy(rawId: unknown, partner: CallingPartner): Promise<void> {
    const opId = operationIdOf(rawId);
    for (const table of ['operation_federated_orgs', 'operation_allied_participants'] as const) {
        const { error } = await supabase.from(table).delete().eq('organization_id', ORG).eq('operation_id', opId).eq('peer_id', partner.id);
        handleSupabaseError({ error, message: 'The answer was not saved' });
    }
    operationsChanged();
}

/** One of the partner's people answers, or takes the answer back. It can only ever reach this partner's own rows. */
export async function answeredBy(rawId: unknown, partner: CallingPartner, body: Record<string, unknown>): Promise<void> {
    const opId = operationIdOf(rawId);
    if (!(await placeOf(opId, partner)).accepted) throw new NotTheirs();
    const handle = stripHtmlSingleLine(body.remoteUserHandle, 120);
    if (!handle) throw new Malformed();
    const own = () => supabase.from('operation_allied_participants');
    if (body.removed === true) {
        // As sent, too: an older version stored it that way
        const { error } = await own().delete().eq('organization_id', ORG).eq('operation_id', opId).eq('peer_id', partner.id).in('remote_user_handle', [...new Set([handle, String(body.remoteUserHandle).slice(0, 120)])]);
        handleSupabaseError({ error, message: 'The answer was not removed' });
    } else {
        const { count, error: countError } = await own().select('remote_user_handle', { count: 'exact', head: true }).eq('organization_id', ORG).eq('operation_id', opId).eq('peer_id', partner.id);
        if (countError || typeof count !== 'number') handleSupabaseError({ error: countError ?? { message: 'no count' }, message: 'The partner\'s people could not be counted' });
        if ((count ?? GUESTS_MAX) >= GUESTS_MAX) {
            const { data: known, error } = await own().select('remote_user_handle').eq('organization_id', ORG).eq('operation_id', opId).eq('peer_id', partner.id).eq('remote_user_handle', handle).maybeSingle();
            handleSupabaseError({ error, message: 'The partner\'s people could not be read' });
            if (!known) throw new NotTheirs();
        }
        const { error } = await own().upsert({
            organization_id: ORG, operation_id: opId, peer_id: partner.id, remote_user_handle: handle,
            display_name: nameFrom(body.displayName) || null, avatar_url: null, role: stripHtmlSingleLine(body.role, 120) || null, ship_text: stripHtmlSingleLine(body.shipText, 200) || null,
            rsvp_status: answerOf(body.rsvpStatus), is_ready: body.isReady === true, updated_at: nowIso(),
        }, { onConflict: 'operation_id,peer_id,remote_user_handle' });
        handleSupabaseError({ error, message: 'The answer was not saved' });
    }
    await bump(opId);
    // The partner's own copy lists its people: it gets the new list as any other change
    pushSoon(opId);
    operationsChanged();
}

// ── Our own screens ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The partners on one of our operations, with the people each one sends. The caller has already shown it may read the operation. */
export async function guestsOn(opId: string): Promise<LinkOpGuest[]> {
    const links = await linksOf(opId);
    if (links.length === 0) return [];
    const [partners, people, r] = await Promise.all([partnersOf(links.map((l) => l.peer_id)), guestRows(opId), readied(opId)]);
    return links.filter((l) => partners.get(l.peer_id)?.status === 'Active').map((l) => {
        const p = partners.get(l.peer_id)!;
        const held = !takesOperations(p) ? NOT_ON_WORDS : r ? HELD_WORDS[heldFrom(r.op, r.stays, r.ceiling, p, seesDraft(p, l.accepted)) as Held] ?? null : null;
        return {
            partnerId: l.peer_id, partnerName: nameOf(p), partnerTheirName: theirNameOf(p), accepted: l.accepted, invitedAt: l.invited_at, held,
            people: people.filter((g) => g.peer_id === l.peer_id).map((g) => ({
                name: nameFrom(g.display_name) || nameFrom(g.remote_user_handle) || 'Member', role: stripHtmlSingleLine(g.role, 120) || null, ship: stripHtmlSingleLine(g.ship_text, 200) || null, answer: answerOf(g.rsvp_status), ready: g.is_ready,
            })),
        };
    });
}
