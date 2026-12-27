// Partners' operations we are asked to: our read-only copy, our yes or no, and our people's answers.
import { permissionSatisfied } from '../permissionImplications.js';
import { moduleSwitchOf } from '../db/common.js';
import { ORG, callPartner, handleSupabaseError, log, nowIso, objectOf, operationsChanged, refuse, supabase } from './store.js';
import { answered, didNotAnswer, mayCall } from './state.js';
import { channelsOf } from './partners.js';
import { operationIdOf } from './host.js';
import { shownPeople } from './people.js';
import { nameOf, theirNameOf, type NamedRow } from './names.js';
import { GONE, KEPT_SIZE, Malformed, answerOf, saidAs, type Said, ourAnswersOn, planOf, storableSnapshot, versionOf } from './projection.js';
import { LINK_ANSWERS, type LinkOpPlan, type LinkOperation } from './types.js';
import { markOpAnswer, markOpPeople, onMyrsi } from '../myrsiAlly/soon.js';
import { isMyrsi } from '../myrsiAlly/store.js';

/** Invitations of one partner nobody has said yes to, answered or taken back ones included. */
export const INVITES_MAX = 200;
const PULLS_A_ROUND = 5;
/** The most the plans of one partner may fill here together, in characters. A real one is a few thousand. */
export const KEPT_MAX = 25_000_000;
/** What a copy counts for that an older version stored without its size. */
const UNKNOWN_SIZE = 50_000;

const mirrors = () => supabase.from('mirrored_operations');
const one = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

/** Whether we do joint operations with this partner at all. Without it nothing it says about operations is taken. */
async function withOperations(partnerId: string): Promise<boolean> {
    const { data, error } = await supabase.from('alliance_peers').select('channels').eq('organization_id', ORG).eq('id', partnerId).eq('status', 'Active').maybeSingle();
    handleSupabaseError({ error, message: 'The partner could not be read' });
    return channelsOf(data?.channels).operations === true;
}

interface Held { id: string; host_peer_id: string; version: number; accepted: boolean; revoked_at: string | null }
async function heldCopy(opId: string): Promise<Held | null> {
    const { data, error } = await mirrors().select('id, host_peer_id, version, accepted, revoked_at').eq('organization_id', ORG).eq('id', opId).maybeSingle();
    handleSupabaseError({ error, message: 'Our copy could not be read' });
    return data as Held | null;
}

/** Room for one more invitation of this partner. What it took back again makes room first. */
async function roomFor(partnerId: string): Promise<boolean> {
    const open = async (): Promise<number> => {
        const { count, error } = await mirrors().select('id', { count: 'exact', head: true }).eq('organization_id', ORG).eq('host_peer_id', partnerId).eq('accepted', false);
        if (error || typeof count !== 'number') throw new Error('The invitations could not be counted.');
        return count;
    };
    if (await open() < INVITES_MAX) return true;
    const { error } = await mirrors().delete().eq('organization_id', ORG).eq('host_peer_id', partnerId).eq('accepted', false).not('revoked_at', 'is', null);
    handleSupabaseError({ error, message: 'Old invitations could not be cleared' });
    return await open() < INVITES_MAX;
}

/**
 * Stores an invitation. An operation we said yes to under another partner stays that partner's. One it took back, or one nobody here
 * has answered, gives way: a partner cannot keep another's invitation from us by naming its number first.
 */
export async function storeInvite(partnerId: string, opId: string, version: number, snapshot: Record<string, unknown> | null): Promise<boolean> {
    const known = await heldCopy(opId);
    const others = known !== null && known.host_peer_id !== partnerId;
    if (others) log.warn('two partners name the same operation', { operationId: opId, partnerId, heldBy: known.host_peer_id, kept: known.accepted && !known.revoked_at });
    if (others && known.accepted && !known.revoked_at) return false;
    if (!await fits(partnerId, opId, snapshot)) return false;
    const set = { snapshot, version, snapshot_updated_at: nowIso(), accepted: false, accepted_at: null, invited_at: nowIso(), revoked_at: null };
    if (known && !others) {
        const { error } = await mirrors().update(set).eq('organization_id', ORG).eq('id', opId).eq('host_peer_id', partnerId);
        handleSupabaseError({ error, message: 'The invitation was not saved' });
        return true;
    }
    if (!await roomFor(partnerId)) { log.warn('a partner has too many invitations open; one more was dropped', { partnerId }); return false; }
    if (known) {
        // Only while it still stands as it was read: a yes given meanwhile counts
        const q = mirrors().update({ ...set, host_peer_id: partnerId }).eq('organization_id', ORG).eq('id', opId).eq('host_peer_id', known.host_peer_id);
        const { data, error } = await (known.revoked_at ? q.not('revoked_at', 'is', null) : q.eq('accepted', false)).select('id');
        handleSupabaseError({ error, message: 'The invitation was not saved' });
        if ((data ?? []).length === 0) return false;
        // What our members answered was said to the other partner
        const { error: partsError } = await supabase.from('mirrored_operation_participation').delete().eq('organization_id', ORG).eq('mirror_op_id', opId);
        handleSupabaseError({ error: partsError, message: 'Old answers were not cleared' });
        confirmed.delete(opId);
        return true;
    }
    // Not an upsert: two partners naming one id at once must not end with the later one holding it
    const { error } = await mirrors().insert({ id: opId, organization_id: ORG, host_peer_id: partnerId, ...set });
    if (error?.code === '23505') return false;
    handleSupabaseError({ error, message: 'The invitation was not saved' });
    return true;
}

/** Partners whose last plan found no room. Said on their page by the next round. */
const full = new Set<string>();
/** Whether this plan still fits in what one partner may fill. */
async function fits(partnerId: string, opId: string, snapshot: Record<string, unknown> | null): Promise<boolean> {
    if (!snapshot) return true;
    const { data, error } = await mirrors().select(`id, size:snapshot->>${KEPT_SIZE}`).eq('organization_id', ORG).eq('host_peer_id', partnerId).neq('id', opId).not('snapshot', 'is', null).limit(1000);
    handleSupabaseError({ error, message: 'What a partner fills could not be read' });
    const rows = (data ?? []) as unknown as Array<{ size?: unknown }>;
    const kept = rows.reduce((n, r) => n + (Number(r.size) || UNKNOWN_SIZE), 0);
    if (rows.length < 1000 && kept + Number(snapshot[KEPT_SIZE]) <= KEPT_MAX) return true;
    log.warn('a partner fills all the room its operations have; one was not stored', { partnerId, operationId: opId });
    full.add(partnerId);
    return false;
}
/** Saves a newer copy, if there is room for it. */
async function keep(opId: string, partnerId: string, copy: ReturnType<typeof copyOf>, more: Record<string, unknown> = {}): Promise<boolean> {
    if (!await fits(partnerId, opId, copy.snapshot)) return false;
    await write(opId, partnerId, { ...copy, ...more });
    return true;
}

async function write(opId: string, partnerId: string, set: Record<string, unknown>): Promise<void> {
    const { error } = await mirrors().update(set).eq('organization_id', ORG).eq('id', opId).eq('host_peer_id', partnerId);
    handleSupabaseError({ error, message: 'Our copy was not saved' });
}
const copyOf = (raw: Record<string, unknown>): { snapshot: Record<string, unknown> | null; version: number; snapshot_updated_at: string } =>
    ({ snapshot: storableSnapshot(raw.snapshot), version: versionOf(raw.version), snapshot_updated_at: nowIso() });

// ── What the host tells us ─────────────────────────────────────────────────────────────────────────────────────────────

/** An operation of an org on myrsi.org as it stands there. False: there is no room for it here. */
export async function keepAllys(partnerId: string, opId: string, body: { version: number; snapshot: Record<string, unknown> }): Promise<boolean> {
    return keep(opId, partnerId, copyOf(body), { revoked_at: null, wanted_version: 0 });
}
export async function dropAllys(partnerId: string, opIds: readonly string[]): Promise<void> {
    for (const opId of opIds) await write(opId, partnerId, { ...WITHDRAWN(), wanted_version: 0 });
}

export async function invited(partnerId: string, body: Record<string, unknown>): Promise<void> {
    const opId = operationIdOf(body.op_id);
    if (!await withOperations(partnerId)) return;
    const { snapshot, version } = copyOf({ version: 0, ...body });
    if (await storeInvite(partnerId, opId, version, snapshot)) operationsChanged();
}

export async function pushed(partnerId: string, body: Record<string, unknown>): Promise<void> {
    const opId = operationIdOf(body.op_id);
    if (!await withOperations(partnerId)) return;
    const known = await heldCopy(opId);
    if (!known || known.host_peer_id !== partnerId || known.revoked_at) return;
    if (body.event === 'cancel') await write(opId, partnerId, { ...WITHDRAWN(), snapshot_updated_at: nowIso() });
    else {
        const copy = copyOf(body);
        if (copy.version <= known.version || !await keep(opId, partnerId, copy)) return;
    }
    operationsChanged();
}

/** Heard whatever is switched on here: it only ever takes away. */
export async function takenBack(partnerId: string, body: Record<string, unknown>): Promise<void> {
    await write(operationIdOf(body.op_id), partnerId, WITHDRAWN());
    operationsChanged();
}
/** No longer ours to see: nothing of the plan stays. */
const WITHDRAWN = (): { revoked_at: string; snapshot: null } => ({ revoked_at: nowIso(), snapshot: null });

// ── Our screens ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface LinkViewer { id?: number; permissions?: readonly string[] | null; clearanceLevel?: { level?: number } | null; limitingMarkers?: ReadonlyArray<{ code?: string }> | null }

/** The rule of our own operations, read off the copy: a manager sees all, anybody else needs the level and every marker by its code. */
export function maySee(plan: Pick<LinkOpPlan, 'clearanceLevel' | 'markers'> | null, viewer: LinkViewer): boolean {
    if (permissionSatisfied(viewer.permissions as string[] | undefined, 'operations:manage')) return true;
    if (!plan) return true;
    if (plan.clearanceLevel > (viewer.clearanceLevel?.level ?? 0)) return false;
    const held = new Set((viewer.limitingMarkers ?? []).map((m) => m.code));
    return plan.markers.every((m) => held.has(m.code));
}
/** Saying yes binds the whole org: for those who run its operations, and those who look after its partners. */
const mayAnswerInvites = (v: LinkViewer): boolean => ['operations:manage', 'alliance:manage'].some((p) => permissionSatisfied(v.permissions as string[] | undefined, p));
function assertAnswersInvites(v: LinkViewer): void {
    if (!mayAnswerInvites(v)) throw refuse('Your role may not answer for the org.', 'authz.permission_denied', { userId: v.id ?? null }, 403);
}

const COPY_COLS = 'id, host_peer_id, snapshot, snapshot_updated_at, accepted, invited_at, peer:alliance_peers!inner(label, peer_org_name, status, pairing_state, base_url, channels)';
type Copy = { id: string; host_peer_id: string; snapshot: unknown; snapshot_updated_at: string | null; accepted: boolean; invited_at: string; peer: unknown };
/** How a partner stands whose server has refused us again and again (engine.ts): what we hold of it may be long gone there. */
export const REFUSED_STATE = 'refused';
function shown(r: Omit<Copy, 'snapshot'>, plan: LinkOpPlan | null, viewer: LinkViewer): LinkOperation | null {
    if (!r.accepted && !mayAnswerInvites(viewer)) return null;
    if (!maySee(plan, viewer)) return null;
    type Peer = NamedRow & { base_url: string; channels: unknown };
    const p = one(r.peer as Peer | Peer[]);
    // Switched off with an org on myrsi.org: its list is not taken either, so what is here may be long gone there
    if (p && isMyrsi(p) && channelsOf(p.channels).operations !== true) return null;
    return { id: r.id, partnerId: r.host_peer_id, partnerName: nameOf(p), partnerTheirName: theirNameOf(p), accepted: r.accepted, invitedAt: r.invited_at, updatedAt: r.snapshot_updated_at, plan };
}

/** Copies an older version stored as they came are rebuilt once, one at a time. One that cannot be is fetched again. */
async function rebuildOldCopies(): Promise<void> {
    const { data, error } = await mirrors().select('id').eq('organization_id', ORG).not('snapshot', 'is', null).is(`snapshot->>${KEPT_SIZE}`, null).order('id', { ascending: true }).limit(LISTED_MAX);
    handleSupabaseError({ error, message: 'Older copies could not be read' });
    for (const { id } of (data ?? []) as Array<{ id: string }>) {
        const { data: row, error: readError } = await mirrors().select('version, snapshot').eq('organization_id', ORG).eq('id', id).maybeSingle();
        handleSupabaseError({ error: readError, message: 'An older copy could not be read' });
        if (!row) continue;
        let set: Record<string, unknown>;
        try { set = { snapshot: storableSnapshot(row.snapshot) }; } catch { set = { snapshot: null, version: 0 }; }
        const { error: wrote } = await mirrors().update(set).eq('organization_id', ORG).eq('id', id).eq('version', row.version);
        handleSupabaseError({ error: wrote, message: 'An older copy was not rebuilt' });
    }
}

const LISTED_MAX = 200;
const LIST_PAGE = 50;
/** The head of each plan alone: what a list draws, and what says who may see it. */
const HEAD_COLS = `${COPY_COLS.replace(' snapshot,', '')}, size:snapshot->>${KEPT_SIZE}, name:snapshot->>name, kind:snapshot->>type, opStatus:snapshot->>status, level:snapshot->clearanceLevel, markers:snapshot->limitingMarkers, starts:snapshot->>scheduledStart`;
type Head = Omit<Copy, 'snapshot'> & { size?: unknown; name?: unknown; kind?: unknown; opStatus?: unknown; level?: unknown; markers?: unknown; starts?: unknown };
/** Without its size it was not rebuilt, and nobody can say who may see it. */
const headOf = (r: Head): LinkOpPlan | null => planOf({ name: r.name, type: r.kind, status: r.opStatus, clearanceLevel: r.size ? r.level : 'unreadable', limitingMarkers: r.markers, scheduledStart: r.starts });

/** What says who may see an operation we said yes to, for whoever names our people to its host. Null: no such copy stands, or its plan is not here. */
export async function acceptedPlan(partnerId: string, opId: string): Promise<LinkOpPlan | null> {
    const { data, error } = await mirrors().select(HEAD_COLS).eq('organization_id', ORG).eq('id', opId).eq('host_peer_id', partnerId).eq('accepted', true).is('revoked_at', null).maybeSingle();
    handleSupabaseError({ error, message: 'Our copy could not be read' });
    const row = data as unknown as Head | null;
    return row && (row.size || row.name) ? headOf(row) : null;
}

export async function listOperations(viewer: LinkViewer): Promise<LinkOperation[]> {
    await rebuildOldCopies().catch((err: unknown) => log.warn('older copies were not rebuilt', { kind: err instanceof Error ? err.name : typeof err }));
    const out: LinkOperation[] = [];
    for (let at = 0; at < LISTED_MAX; at += LIST_PAGE) {
        let q = mirrors().select(HEAD_COLS).eq('organization_id', ORG).is('revoked_at', null).eq('peer.status', 'Active').neq('peer.pairing_state', REFUSED_STATE);
        if (!mayAnswerInvites(viewer)) q = q.eq('accepted', true);
        const { data, error } = await q.order('invited_at', { ascending: false }).order('id', { ascending: true }).range(at, at + LIST_PAGE - 1);
        handleSupabaseError({ error, message: 'The partners\' operations could not be read' });
        const rows = (data ?? []) as unknown as Head[];
        for (const r of rows) {
            const op = shown(r, r.size || r.name ? headOf(r) : null, viewer);
            if (op) out.push(op);
        }
        if (rows.length < LIST_PAGE) break;
    }
    return out;
}

export const COPY_GONE_WORDS = 'That operation is no longer here.';
const gone = (opId: unknown) => refuse(COPY_GONE_WORDS, 'authz.not_found.denied', { operationId: typeof opId === 'string' ? opId.slice(0, 40) : null }, 404);

async function copyFor(rawId: unknown, viewer: LinkViewer): Promise<{ op: LinkOperation }> {
    // The acts sit behind Alliances alone (api/services.ts)
    if (await moduleSwitchOf(ORG, 'operations') !== true) throw refuse('Operations is switched off.', 'authz.module.denied', {}, 403);
    let opId: string;
    try { opId = operationIdOf(rawId); } catch { throw gone(rawId); }
    const { data, error } = await mirrors().select(COPY_COLS).eq('organization_id', ORG).eq('id', opId).is('revoked_at', null).eq('peer.status', 'Active').neq('peer.pairing_state', REFUSED_STATE).maybeSingle();
    handleSupabaseError({ error, message: 'The operation could not be read' });
    const row = data as unknown as Copy | null;
    const op = row ? shown(row, planOf(row.snapshot), viewer) : null;
    if (!op) throw gone(opId);
    return { op };
}

/** One partner's operation, with our own people's answers. Asks the host for news on the way, inside its budget. */
export async function readOperation(rawId: unknown, viewer: LinkViewer): Promise<LinkOperation> {
    const first = await copyFor(rawId, viewer);
    if (first.op.accepted) await refresh(first.op.id, first.op.partnerId);
    const { op } = await copyFor(rawId, viewer);
    const { data, error } = await supabase.from('mirrored_operation_participation').select('user_id, rsvp_status, ship_text, is_ready, user:users!mirrored_operation_participation_user_id_fkey(name, deleted_at, departed_at)')
        .eq('organization_id', ORG).eq('mirror_op_id', op.id).order('updated_at', { ascending: true }).limit(500);
    handleSupabaseError({ error, message: 'Our answers could not be read' });
    type Part = { user_id: number; rsvp_status: string; ship_text: string | null; is_ready: boolean; user: unknown };
    const ours = ((data ?? []) as unknown as Part[]).flatMap((p) => {
        const u = one(p.user as { name: string; deleted_at: string | null; departed_at: string | null } | null);
        return u && !u.deleted_at && !u.departed_at ? [{ userId: p.user_id, name: u.name, answer: answerOf(p.rsvp_status), ship: p.ship_text, ready: p.is_ready }] : [];
    });
    return { ...op, ours };
}

/** A page several people read asks the host once in this long, not once for each of them. */
const FRESH_MS = 10_000;
const askedAt = new Map<string, number>();
async function refresh(opId: string, partnerId: string): Promise<void> {
    if (await onMyrsi(partnerId)) return;
    if (Date.now() - (askedAt.get(opId) ?? 0) < FRESH_MS || !mayCall(partnerId)) return;
    if (askedAt.size > 1000) askedAt.clear();
    askedAt.set(opId, Date.now());
    const known = await heldCopy(opId);
    if (!known) return;
    try {
        const res = await callPartner(partnerId, `/api/alliance/op/${opId}?since=${known.version}`);
        if (!res?.ok) return;
        await write(opId, partnerId, { last_polled_at: nowIso() });
        const body = objectOf(res.body);
        if (!body || body.unchanged === true || body.op_id !== opId) return;
        const copy = copyOf(body);
        if (copy.version > known.version) await keep(opId, partnerId, copy);
    } catch (err) {
        // The copy we have is shown
        log.info('a partner\'s operation could not be asked for', { operationId: opId, kind: err instanceof Error ? err.name : typeof err });
    }
}

export const HOST_SILENT_WORDS = 'The partner\'s server did not confirm. Try again in a moment.';

export const CHANGED_HANDS_WORDS = 'This invitation has changed. Open it again.';

/** `fromPartner`: whose invitation was on the screen. Another partner's under the same number is not what was agreed to. */
export async function acceptOperation(rawId: unknown, viewer: LinkViewer, fromPartner?: unknown): Promise<void> {
    assertAnswersInvites(viewer);
    const { op } = await copyFor(rawId, viewer);
    if (fromPartner !== undefined && fromPartner !== op.partnerId) throw refuse(CHANGED_HANDS_WORDS, 'link.refused', { operationId: op.id, partnerId: op.partnerId }, 409);
    if (op.accepted) return;
    if (!await withOperations(op.partnerId)) throw refuse('Joint operations are switched off for this partner.', 'link.refused', { partnerId: op.partnerId }, 409);
    const yes = { accepted: true, accepted_at: nowIso() };
    if (await onMyrsi(op.partnerId)) {
        await write(op.id, op.partnerId, yes);
        await markOpAnswer(op.partnerId, op.id, true);
        return operationsChanged();
    }
    let body: Record<string, unknown> | null = null;
    try {
        const res = await callPartner(op.partnerId, `/api/alliance/op/${op.id}/accept`, { method: 'POST', body: { v: 1, op_id: op.id } });
        body = res?.ok ? objectOf(res.body) : null;
    } catch { await didNotAnswer(op.partnerId); }
    if (!body || body.op_id !== op.id) throw refuse(HOST_SILENT_WORDS, 'link.host.silent', { partnerId: op.partnerId }, 502);
    if (!await keep(op.id, op.partnerId, copyOf(body), yes)) await write(op.id, op.partnerId, yes);
    operationsChanged();
}

export async function declineOperation(rawId: unknown, viewer: LinkViewer): Promise<void> {
    assertAnswersInvites(viewer);
    const { op } = await copyFor(rawId, viewer);
    if (await onMyrsi(op.partnerId)) await markOpAnswer(op.partnerId, op.id, false);
    else await callPartner(op.partnerId, `/api/alliance/op/${op.id}/decline`, { method: 'POST', body: { v: 1, op_id: op.id } })
        .catch((err: unknown) => log.warn('a partner was not told we declined', { operationId: op.id, kind: err instanceof Error ? err.name : typeof err }));
    const { error } = await mirrors().delete().eq('organization_id', ORG).eq('id', op.id).eq('host_peer_id', op.partnerId);
    handleSupabaseError({ error, message: 'The answer was not saved' });
    operationsChanged();
}

// ── Our people's answers ───────────────────────────────────────────────────────────────────────────────────────────────

/** The one name an answer is filed under at the host: the RSI handle, as every 15.x server sends it. */
const filedUnder = (userId: number, handle: string | null): string => (handle ?? `user-${userId}`).slice(0, 120);

/** What each host has confirmed since this server started, by operation and then by the name it is filed under. */
const confirmed = new Map<string, Map<string, string>>();
/** Partners an answer of ours did not reach, and those whose copies we have compared with our answers since the start. */
const unsent = new Set<string>();
const compared = new Set<string>();
export const unsentTo = (partnerId: string): boolean => unsent.has(partnerId);
export const owesAnswers = (partnerId: string): boolean => unsent.has(partnerId) || !compared.has(partnerId);

async function tellHost(partnerId: string, opId: string, body: Said & { remoteUserHandle: string }): Promise<boolean> {
    if (await onMyrsi(partnerId)) { await markOpPeople(partnerId, opId); return true; }
    try {
        const res = await callPartner(partnerId, `/api/alliance/op/${opId}/rsvp`, { method: 'POST', body: { v: 1, op_id: opId, ...body } });
        if (res?.ok) {
            await answered(partnerId);
            if (confirmed.size > 1000) confirmed.clear();
            const here = confirmed.get(opId) ?? new Map<string, string>();
            confirmed.set(opId, here.set(body.remoteUserHandle, saidAs(body)));
            return true;
        }
        // Too many calls in this minute, or its own trouble: the next round says it again. A plain no is an answer
        if (!res || res.status === 429 || res.status >= 500) unsent.add(partnerId);
        return false;
    } catch (err) {
        log.warn('an answer did not reach the host', { partnerId, operationId: opId, kind: err instanceof Error ? err.name : typeof err });
        unsent.add(partnerId);
        await didNotAnswer(partnerId);
        return false;
    }
}

async function openFor(rawId: unknown, viewer: LinkViewer): Promise<LinkOperation> {
    const { op } = await copyFor(rawId, viewer);
    if (!op.accepted || !op.plan) throw gone(op.id);
    if (op.plan.status === 'Concluded') throw refuse('This operation has ended.', 'link.refused', { operationId: op.id }, 409);
    return op;
}
async function me(viewer: LinkViewer): Promise<{ id: number; label: string; handle: string | null }> {
    const id = viewer.id;
    const who = typeof id === 'number' ? (await shownPeople([id])).get(id) : undefined;
    if (typeof id !== 'number' || !who) throw refuse('Only members can answer.', 'authz.permission_denied', {}, 403);
    return { id, ...who };
}

/** Our member's answer. `told` is false when the host has not confirmed it: it is sent again when the host is back. */
export async function answerOperation(rawId: unknown, viewer: LinkViewer, raw: { answer?: unknown; ship?: unknown; ready?: unknown }): Promise<{ told: boolean }> {
    if (!(LINK_ANSWERS as readonly unknown[]).includes(raw.answer)) throw refuse('That is not an answer.');
    const op = await openFor(rawId, viewer);
    const who = await me(viewer);
    const ship = typeof raw.ship === 'string' && raw.ship.trim() !== '' ? raw.ship.trim().slice(0, 200) : null;
    const ready = raw.ready === true;
    const { error } = await supabase.from('mirrored_operation_participation').upsert({
        organization_id: ORG, mirror_op_id: op.id, user_id: who.id, rsvp_status: raw.answer, ship_text: ship, is_ready: ready, updated_at: nowIso(),
    }, { onConflict: 'mirror_op_id,user_id' });
    handleSupabaseError({ error, message: 'Your answer was not saved' });
    mayCall(op.partnerId, true);
    const told = await tellHost(op.partnerId, op.id, { remoteUserHandle: filedUnder(who.id, who.handle), displayName: who.label, shipText: ship ?? undefined, rsvpStatus: raw.answer as string, isReady: ready });
    operationsChanged();
    return { told };
}

export async function withdrawAnswer(rawId: unknown, viewer: LinkViewer): Promise<{ told: boolean }> {
    const { op } = await copyFor(rawId, viewer);
    const who = await me(viewer);
    const { error } = await supabase.from('mirrored_operation_participation').delete().eq('organization_id', ORG).eq('mirror_op_id', op.id).eq('user_id', who.id);
    handleSupabaseError({ error, message: 'Your answer was not removed' });
    mayCall(op.partnerId, true);
    const told = await tellHost(op.partnerId, op.id, { remoteUserHandle: filedUnder(who.id, who.handle), removed: true });
    operationsChanged();
    return { told };
}

/**
 * Our answers the host does not have, and out with those it still lists and we no longer hold. `all` after it was away: it may have
 * come back from an older copy, so what it confirmed before counts for nothing. Cut short by the budget, the next round goes on.
 */
export async function sendAnswersAgain(partnerId: string, all: boolean): Promise<void> {
    if (!await withOperations(partnerId)) { unsent.delete(partnerId); compared.add(partnerId); return; }
    unsent.delete(partnerId);
    const tell = async (opId: string, body: Said & { remoteUserHandle: string }): Promise<boolean> => {
        if (!mayCall(partnerId)) { unsent.add(partnerId); return false; }
        return await tellHost(partnerId, opId, body) || !unsent.has(partnerId);
    };
    // The heads first, then one plan's list at a time
    const { data, error } = await mirrors().select('id, status:snapshot->>status').eq('organization_id', ORG).eq('host_peer_id', partnerId).eq('accepted', true).is('revoked_at', null).order('invited_at', { ascending: false }).limit(100);
    handleSupabaseError({ error, message: 'Our copies could not be read' });
    const copies = ((data ?? []) as unknown as Array<{ id: string; status?: unknown }>).filter((c) => planOf({ status: c.status })?.status !== 'Concluded');
    for (const c of copies) {
        const { data: theirList, error: listError } = await mirrors().select('id, people:snapshot->alliedParticipants').eq('organization_id', ORG).eq('id', c.id).maybeSingle();
        handleSupabaseError({ error: listError, message: 'Our copy could not be read' });
        const { data: parts, error: partsError } = await supabase.from('mirrored_operation_participation').select('user_id, rsvp_status, ship_text, is_ready').eq('organization_id', ORG).eq('mirror_op_id', c.id).limit(500);
        handleSupabaseError({ error: partsError, message: 'Our answers could not be read' });
        const rows = (parts ?? []) as Array<{ user_id: number; rsvp_status: string; ship_text: string | null; is_ready: boolean }>;
        const people = await shownPeople(rows.map((r) => r.user_id));
        const filed = new Set<string>();
        const listed = ourAnswersOn({ alliedParticipants: (theirList as unknown as { people?: unknown } | null)?.people });
        const has = (handle: string): string | undefined => (all ? undefined : confirmed.get(c.id)?.get(handle) ?? listed.get(handle));
        for (const r of rows) {
            const who = people.get(r.user_id);
            if (!who) continue;
            const handle = filedUnder(r.user_id, who.handle);
            filed.add(handle);
            const said = { displayName: who.label, shipText: r.ship_text ?? undefined, rsvpStatus: r.rsvp_status, isReady: r.is_ready };
            if (has(handle) !== saidAs(said) && !await tell(c.id, { remoteUserHandle: handle, ...said })) return;
        }
        for (const handle of new Set([...listed.keys(), ...(confirmed.get(c.id)?.keys() ?? [])])) {
            if (!filed.has(handle) && has(handle) !== GONE && !await tell(c.id, { remoteUserHandle: handle, removed: true })) return;
        }
    }
    compared.add(partnerId);
}

/** We parted from a partner: its operations are no longer ours to see. */
export async function closeCopies(partnerId: string): Promise<void> {
    const open = await mirrors().update(WITHDRAWN()).eq('organization_id', ORG).eq('host_peer_id', partnerId).is('revoked_at', null);
    // And what is left of those taken back before
    const old = await mirrors().update({ snapshot: null }).eq('organization_id', ORG).eq('host_peer_id', partnerId).not('snapshot', 'is', null);
    handleSupabaseError({ error: open.error ?? old.error, message: 'The partner\'s operations were not closed' });
    operationsChanged();
}

// ── The round ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const missing = new Map<string, number>();
const shrunk = new Map<string, number>();
/** Operations that could not be fetched or stored, and until when they are passed by: they must not use up every round. */
const passedBy = new Map<string, number>();
const PASS_BY_MS = 15 * 60_000;
export function forgetRounds(): void { passedBy.clear(); full.clear(); missing.clear(); shrunk.clear(); confirmed.clear(); unsent.clear(); compared.clear(); askedAt.clear(); }

export interface Round { ok: boolean; up: boolean; pulled: number; ended: number; left: number; alert?: string }
const NOTHING = { ok: false, pulled: 0, ended: 0, left: 0 };
export const RESTORED_WORDS = 'This partner\'s operations went back to an older state. Our copies follow it.';
export const FEWER_WORDS = (gone: number, all: number): string => `This partner no longer lists ${gone} of ${all} operations. They stay here until it says so again.`;
export const FULL_WORDS = 'This partner has filled all the room we keep for one partner\'s operations. Its newest changes are not shown.';

type Why = 'stale' | 'older' | 'missing' | 'restored' | 'asked again';

/** Compares what we hold with the host's list and fetches what differs, until `until`. Throws when the line fails. */
export async function reconcile(partnerId: string, until = Infinity): Promise<Round> {
    if (!await withOperations(partnerId)) return { ...NOTHING, up: false };
    const res = await callPartner(partnerId, '/api/alliance/op-manifest');
    if (!res) return { ...NOTHING, up: false };
    const list = res.ok ? objectOf(res.body) : null;
    const accepted = list?.accepted;
    // An answer we cannot read says nothing, and ends nothing
    if (!list || list.v !== 1 || accepted === null || typeof accepted !== 'object' || Array.isArray(accepted) || !Array.isArray(list.invited)) return { ...NOTHING, up: true };

    const { data, error } = await mirrors().select('id, host_peer_id, version, accepted, revoked_at').eq('organization_id', ORG).eq('host_peer_id', partnerId).limit(1000);
    handleSupabaseError({ error, message: 'Our copies could not be read' });
    const ours = (data ?? []) as Held[];
    const byId = new Map(ours.map((m) => [m.id, m]));

    const pulls: Array<{ opId: string; why: Why; version: number }> = [];
    const listed = new Set<string>();
    const idOf = (raw: unknown): string | null => { try { return operationIdOf(raw); } catch { return null; } };
    for (const [raw, version] of Object.entries(accepted).slice(0, 2000)) {
        const opId = idOf(raw);
        if (!opId || typeof version !== 'number' || !Number.isFinite(version)) continue;
        listed.add(opId);
        const mine = byId.get(opId);
        if (!mine || (!mine.accepted && !mine.revoked_at)) { if (!mine) pulls.push({ opId, why: 'missing', version: 0 }); else if (version !== mine.version) pulls.push({ opId, why: version > mine.version ? 'stale' : 'older', version: mine.version }); }
        else if (mine.revoked_at) pulls.push({ opId, why: 'restored', version: 0 });
        else if (version > mine.version) pulls.push({ opId, why: 'stale', version: mine.version });
        else if (version < mine.version) pulls.push({ opId, why: 'older', version: mine.version });
    }
    for (const raw of list.invited.slice(0, 2000)) {
        const opId = idOf(raw);
        if (!opId) continue;
        listed.add(opId);
        const mine = byId.get(opId);
        if (!mine) pulls.push({ opId, why: 'missing', version: 0 });
        else if (mine.revoked_at) pulls.push({ opId, why: 'asked again', version: 0 });
    }

    let pulled = 0;
    let tried = 0;
    let alert: string | undefined;
    if (passedBy.size > 5000) passedBy.clear();
    const now = pulls.filter((p) => (passedBy.get(`${partnerId}:${p.opId}`) ?? 0) < Date.now());
    for (const p of now) {
        if (tried >= PULLS_A_ROUND || Date.now() > until || !mayCall(partnerId)) break;
        tried += 1;
        const done = await pull(partnerId, p.opId, p.why, p.version);
        // The line or this minute's calls gave out: the next round asks for it again
        if (done === null) break;
        if (done) pulled += 1;
        else passedBy.set(`${partnerId}:${p.opId}`, Date.now() + PASS_BY_MS);
        if (done && p.why === 'older') alert = RESTORED_WORDS;
    }
    const left = now.length - tried;
    if (full.delete(partnerId)) alert = FULL_WORDS;

    // An operation the host no longer lists has ended for us. Twice in a row before it goes, and longer when half of them are
    // gone at once: that is more likely a server coming back up than an evening of cancellations.
    const live = ours.filter((m) => !m.revoked_at);
    const gone = live.filter((m) => !listed.has(m.id));
    if (gone.length > live.length / 2) {
        const times = (shrunk.get(partnerId) ?? 0) + 1;
        shrunk.set(partnerId, times);
        if (times < 3) return { ok: true, up: true, pulled, ended: 0, left, alert: alert ?? FEWER_WORDS(gone.length, live.length) };
    } else shrunk.delete(partnerId);
    let ended = 0;
    for (const m of live) {
        if (listed.has(m.id)) { missing.delete(m.id); continue; }
        const times = (missing.get(m.id) ?? 0) + 1;
        if (times < 2) { missing.set(m.id, times); continue; }
        await write(m.id, partnerId, WITHDRAWN());
        missing.delete(m.id);
        ended += 1;
    }
    if (pulled > 0 || ended > 0) operationsChanged();
    return { ok: true, up: true, pulled, ended, left, alert };
}

/** True when our copy is as the host has it, false when it cannot be, null when the host did not get to say. */
async function pull(partnerId: string, opId: string, why: Why, version: number): Promise<boolean | null> {
    try {
        const res = await callPartner(partnerId, `/api/alliance/op/${opId}${why === 'stale' ? `?since=${version}` : ''}`);
        if (!res || res.status === 429 || res.status >= 500) return null;
        const body = res.ok ? objectOf(res.body) : null;
        if (!body || body.unchanged === true || body.op_id !== opId) return false;
        const copy = copyOf(body);
        if (why === 'missing' || why === 'asked again') return await storeInvite(partnerId, opId, copy.version, copy.snapshot);
        // The host's list may bring a copy back, never answer for us: what we had said stays what it was
        if (why === 'restored') return await keep(opId, partnerId, copy, { invited_at: nowIso(), revoked_at: null });
        if (why === 'older') return await keep(opId, partnerId, copy);
        const now = await heldCopy(opId);
        // A push was quicker
        if (!now || copy.version <= now.version) return true;
        return await keep(opId, partnerId, copy);
    } catch (err) {
        if (err instanceof Malformed) return false;
        log.warn('a partner\'s operation could not be fetched', { partnerId, operationId: opId, kind: err instanceof Error ? err.name : typeof err });
        return null;
    }
}
