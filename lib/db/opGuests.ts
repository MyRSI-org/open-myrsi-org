// =============================================================================
// Guests on a joint operation, the server half (lib/operations/guestProjection.ts is the rule)
// =============================================================================
// Boundary 8: a joint operation's people cross between orgs only as guests, and an ally reads the operation only through
// the mirror. Every operation read path (lib/db/ops.ts getOperations, getOperationById, getFullOperationDetails, and
// through them the board channel, an alert's fetch-back, the participant fleet, an EAM's operation) runs
// projectOperationsForReader; the pickers' ids go through guestIdsForReader; a write naming a guest by its key is resolved
// on the operation's own people (resolveGuestKeys). Never a Client of the guest org (by that org's system Client ROLE ID,
// failing closed: assertGuestNotClient). A deliberate cross-org read: only the org of each person the operation already
// names, and through lib/db/guestLabels.ts their label in their own org.

import { createCipheriv, createDecipheriv, createHmac, hkdfSync } from 'node:crypto';
import { supabase, handleSupabaseError, isClientCallerFailClosed } from './common.js';
import { chunksOf } from './exactReads.js';
import { readGuestLabels } from './guestLabels.js';
import { readDoor, type ReadDoor } from './readPace.js';
import { orgsWithheldFrom } from './alliances/reads/partners.js';
import { allianceRefusal } from './alliances/requests.js';
import { SecurityDenial } from '../errors.js';
import { tellGuestSeat } from './alliances/notices.js';
import { alliesLiveAmong, allianceLives } from './alliances/terms.js';
import { listRunDeputies, RUN_GRANT_LIVE_STATUSES } from './opGrants.js';
import { debriefLock, operationLink, type DebriefLockSource } from '../operations/phase.js';
import { withholdCrewPay } from '../operations/crewPay.js';
import { othersMoneyWithheldFrom } from './financeBooks.js';
import { startRead } from '../startRead.js';
import { GUEST_HANDLE_FALLBACK, guestLabelText, PARTNER_WITHHELD_LABEL, WITHHELD_GUEST_LABEL, type GuestLabel } from '../guestLabel.js';
import type { IntelReaderSource } from '../intelReader.js';
import {
    guestUserOf, isGuestKey, isPersonId, mirrorOperationForAlly, personIdsOf, projectOperationGuests, type GuestPerson,
} from '../operations/guestProjection.js';
import { OperationStatus, type HydratedOperation } from '../../types.js';
import { log as baseLog } from '../log.js';
import { memberIdOfIdentity } from '../memberIdentity.js';

const log = baseLog.child({ module: 'db.opGuests' });

/** The guest keys' span: 47 bits, so every key is a negative safe integer. */
const GUEST_KEY_SPAN = 2 ** 47;

/**
 * A person's guest key on one operation: a negative number from a keyed hash of the operation and the person, the same
 * on every read of that operation and different on another, so it names nobody outside it. Throws without a server secret.
 */
export function guestKeyOf(operationId: string, userId: number): number {
    const mac = createHmac('sha256', serverKey('guestKeyOf', GUEST_KEY_LABEL)).update(`op-guest:${String(operationId).toLowerCase()}:${userId}`).digest();
    return -((mac.readUIntBE(0, 6) % GUEST_KEY_SPAN) + 1);
}

/** The HKDF labels: each output is keyed for its purpose alone, never with JWT_SECRET itself. */
const GUEST_KEY_LABEL = 'myrsi op guest key v1';
const OP_NET_IDENTITY_LABEL = 'myrsi op net identity v1';

/**
 * A guest key is drawn on screens, so a keyed hash under the session key itself would be a way to test guesses at it. Read
 * per call, so a rotated secret takes effect at once. Throws without a server secret in production.
 */
function serverKey(fn: string, label: string): Buffer {
    // Never the service-role key.
    const secret = process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'dev-only-op-guest-key');
    if (!secret) throw new Error(`${fn}: no server secret`);
    return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), label, 32));
}

/** A shared operation net's LiveKit identity: this prefix and one AES block (opNetIdentityOf). */
export const OP_NET_IDENTITY_PREFIX = 'g-';
const OP_NET_IDENTITY_MAGIC = Buffer.from('myrsi-op', 'utf8');
const opNetCipherKey = (operationId: string): Buffer =>
    createHmac('sha256', serverKey('opNetIdentityOf', OP_NET_IDENTITY_LABEL)).update(`op-net-identity:${String(operationId).toLowerCase()}`).digest();

/**
 * A caller's LiveKit identity, which every member of the room reads. Never their user id: one AES-256 block (a fixed
 * mark and the id) under a key for this operation alone, so it is the same on every token of theirs for this operation,
 * nobody in the room can read an id out of it (their own included tells them nothing of another's), and the server reads
 * it back (userIdOfOpNetIdentity) for the comms board, set_listen and the EAM's nets.
 */
export function opNetIdentityOf(operationId: string, userId: number): string {
    const block = Buffer.alloc(16);
    OP_NET_IDENTITY_MAGIC.copy(block, 0);
    block.writeBigUInt64BE(BigInt(userId), 8);
    const c = createCipheriv('aes-256-ecb', opNetCipherKey(operationId), null);
    c.setAutoPadding(false);
    return OP_NET_IDENTITY_PREFIX + Buffer.concat([c.update(block), c.final()]).toString('hex');
}

/** The member a 32-hex identity block names under this key, or null where the mark does not open. */
function memberUnder(key: Buffer, hex: string): number | null {
    const d = createDecipheriv('aes-256-ecb', key, null);
    d.setAutoPadding(false);
    const block = Buffer.concat([d.update(Buffer.from(hex, 'hex')), d.final()]);
    if (!block.subarray(0, 8).equals(OP_NET_IDENTITY_MAGIC)) return null;
    const id = Number(block.readBigUInt64BE(8));
    return isPersonId(id) ? id : null;
}

/** The member behind an operation net identity of this operation, or null (another operation's, or not one). */
export function userIdOfOpNetIdentity(operationId: string, identity: string): number | null {
    if (typeof identity !== 'string' || !identity.startsWith(OP_NET_IDENTITY_PREFIX)) return null;
    const hex = identity.slice(OP_NET_IDENTITY_PREFIX.length);
    if (!/^[0-9a-f]{32}$/.test(hex)) return null;
    return memberUnder(opNetCipherKey(operationId), hex);
}

/** The most of one list's guest reads in flight at once. */
const GUEST_READS_MOST = 6;

/** The org of each of these members (the users row, read by id: they are people an operation already names). Strict. */
export async function readOrgsOf(ids: readonly number[], door: ReadDoor = readDoor(GUEST_READS_MOST)): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    const answers = await Promise.all(chunksOf([...new Set(ids)].filter(isPersonId)).map((chunk) =>
        door(async () => supabase.from('users').select('id, organization_id').in('id', chunk).limit(chunk.length))));
    for (const { data, error } of answers) {
        handleSupabaseError({ error, message: 'Failed to read the operation people' });
        for (const r of (data ?? []) as Array<{ id: number; organization_id: string | null }>) if (r.organization_id) out.set(r.id, r.organization_id);
    }
    return out;
}

/** A guest on an operation's roster, for the certificates. */
interface SeatRef { opId: string; hostOrgId: string; userId: number; orgId: string }

const PICK_READ_CAP = 1000;

/**
 * The host picked it for the guest's org on this operation (operation_guest_certifications), the guest's org shares it
 * (alliance_shared_certifications), and the guest holds it (user_certifications), named from their org's list. An empty
 * list when nothing is picked; null for a guest whose reads failed.
 */
async function readGuestCertificates(refs: readonly SeatRef[], door: ReadDoor): Promise<Map<string, GuestPerson['certifications']>> {
    const out = new Map<string, GuestPerson['certifications']>();
    if (refs.length === 0) return out;
    for (const r of refs) out.set(`${r.opId}:${r.userId}`, []);
    const opsByHost = new Map<string, Set<string>>();
    for (const r of refs) opsByHost.set(r.hostOrgId, (opsByHost.get(r.hostOrgId) ?? new Set()).add(r.opId));
    // (op, ally org) -> picked certificate ids
    const picks = new Map<string, Set<number>>();
    const unreadable = new Set<string>();
    for (const [host, opIds] of opsByHost) {
        try {
            for (const chunk of chunksOf([...opIds])) {
                const { data, error } = await door(async () => supabase.from('operation_guest_certifications')
                    .select('operation_id, ally_org_id, certification_id')
                    .eq('organization_id', host).in('operation_id', chunk)
                    .order('certification_id', { ascending: true }).limit(PICK_READ_CAP));
                if (error) throw error;
                const rows = (data ?? []) as Array<{ operation_id: string; ally_org_id: string; certification_id: number }>;
                if (rows.length >= PICK_READ_CAP) throw new Error('the picks: more than one page');
                for (const p of rows) {
                    const k = `${p.operation_id}:${p.ally_org_id}`;
                    picks.set(k, (picks.get(k) ?? new Set()).add(p.certification_id));
                }
            }
        } catch (err) {
            log.warn('guest certificates: the host\'s picks could not be read; shown as unknown', { organizationId: host, err });
            for (const id of opIds) unreadable.add(id);
        }
    }
    const byOrg = new Map<string, SeatRef[]>();
    for (const r of refs) {
        if (unreadable.has(r.opId)) { out.set(`${r.opId}:${r.userId}`, null); continue; }
        if (!picks.has(`${r.opId}:${r.orgId}`)) continue;
        byOrg.set(r.orgId, [...(byOrg.get(r.orgId) ?? []), r]);
    }
    await Promise.all([...byOrg].map(async ([org, seats]) => {
        const wanted = [...new Set(seats.flatMap((s) => [...(picks.get(`${s.opId}:${org}`) ?? [])]))];
        try {
            const shared = new Set<number>();
            const names = new Map<number, string>();
            const held = new Map<number, Set<number>>();
            const holders = [...new Set(seats.map((s) => s.userId))];
            await Promise.all([
                ...chunksOf(wanted).flatMap((chunk) => [
                    door(async () => {
                        const { data: s, error: sErr } = await supabase.from('alliance_shared_certifications').select('certification_id')
                            .eq('organization_id', org).in('certification_id', chunk).limit(chunk.length);
                        if (sErr) throw sErr;
                        for (const row of (s ?? []) as Array<{ certification_id: number }>) shared.add(row.certification_id);
                    }),
                    door(async () => {
                        const { data: c, error: cErr } = await supabase.from('certifications').select('id, name')
                            .eq('organization_id', org).in('id', chunk).limit(chunk.length);
                        if (cErr) throw cErr;
                        for (const row of (c ?? []) as Array<{ id: number; name: string }>) names.set(row.id, row.name);
                    }),
                ]),
                ...chunksOf(holders).flatMap((people) => chunksOf(wanted).map((certs) => door(async () => {
                    const { data: h, error: hErr } = await supabase.from('user_certifications').select('user_id, certification_id')
                        .in('user_id', people).in('certification_id', certs).limit(PICK_READ_CAP);
                    if (hErr) throw hErr;
                    const rows = (h ?? []) as Array<{ user_id: number; certification_id: number }>;
                    if (rows.length >= PICK_READ_CAP) throw new Error('the certificates held: more than one page');
                    for (const row of rows) held.set(row.user_id, (held.get(row.user_id) ?? new Set()).add(row.certification_id));
                }))),
            ]);
            for (const s of seats) {
                const picked = picks.get(`${s.opId}:${org}`) ?? new Set<number>();
                const list = [...picked]
                    .filter((id) => shared.has(id) && held.get(s.userId)?.has(id) && names.has(id))
                    .map((id) => ({ id, name: names.get(id) as string }))
                    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
                out.set(`${s.opId}:${s.userId}`, list);
            }
        } catch (err) {
            log.warn('guest certificates: the guest org\'s certificates could not be read; shown as unknown', { organizationId: org, err });
            for (const s of seats) out.set(`${s.opId}:${s.userId}`, null);
        }
    }));
    return out;
}

/**
 * The viewer of an operation read, as the dispatcher holds them (never a payload field); their clearance, caveats and
 * permissions decide which partner orgs are withheld from them (none on record is the narrowest reader).
 */
export interface GuestReader extends IntelReaderSource {
    id?: number;
    organizationId?: string | null;
    roleId?: number | null;
}

/**
 * The orgs among these withheld from the reader (partners.ts orgsWithheldFrom, our Intelligence's own readers; a reader
 * who cannot be placed is the narrowest), lowercased. One read for the whole answer, never one a row; one that fails
 * withholds every org asked (fail closed, logged). The reader's own org never is.
 */
async function withheldOrgsFor(viewerOrg: string, viewer: IntelReaderSource | null | undefined, orgIds: Iterable<string>, door?: ReadDoor): Promise<ReadonlySet<string>> {
    const own = viewerOrg.toLowerCase();
    const ids = [...new Set([...orgIds].map((id) => id.toLowerCase()))].filter((id) => id !== own);
    if (ids.length === 0) return new Set();
    try {
        return await orgsWithheldFrom(viewerOrg, viewer, ids, door);
    } catch (err) {
        log.warn('guests: whether their orgs are withheld could not be read; each drawn as another org', { organizationId: viewerOrg, err });
        return new Set(ids);
    }
}

/** A member of a partner withheld from the reader: their key on the operation, the withheld words, no certificates. */
const withheldGuest = (operationId: string, userId: number): GuestPerson =>
    ({ key: guestKeyOf(operationId, userId), label: WITHHELD_GUEST_LABEL, certifications: null });

/**
 * An allied org withheld from the reader keeps its row (counted, its state) as `withheld` with no id and no profile, and
 * a logistics line it fulfilled loses the org's id.
 */
function withholdPartnerOrgs<T extends HydratedOperation>(op: T, isWithheld: (orgId: string | null | undefined) => boolean): T {
    const out: T = { ...op };
    if (op.alliedOrgs) {
        out.alliedOrgs = op.alliedOrgs.map((a) => (isWithheld(a.organizationId)
            ? { id: a.id, operationId: a.operationId, accepted: a.accepted, invitedAt: a.invitedAt, ...(a.acceptedAt ? { acceptedAt: a.acceptedAt } : {}), withheld: true as const }
            : a));
    }
    if (op.logistics) {
        out.logistics = op.logistics.map((l) => {
            if (!isWithheld(l.fulfilledByOrgId)) return l;
            const { fulfilledByOrgId: _org, ...kept } = l;
            return kept;
        });
    }
    return out;
}

/**
 * What a reader's projection reads besides who the people are. `certificates` false: no guest's certificates. `door`: the
 * places its reads take (a list's own, beside what else it reads); its own GUEST_READS_MOST without one.
 */
export interface ReaderProjectionOptions { certificates?: boolean; door?: ReadDoor }

/**
 * Every person each operation names, placed in an org (the roster's from its own embed, everyone else read by id); the guests,
 * those not of the viewer's org (an unplaced person included: never read as ours); and `named`, every org the operations name
 * but the viewer's (the guests', the allied list's, a logistics line's), as stored. Strict: a failed read throws.
 */
async function placeOperationPeople(viewerOrg: string, live: readonly HydratedOperation[], door?: ReadDoor): Promise<{ peopleOf: Map<string, number[]>; orgOf: Map<number, string>; foreign: Set<number>; named: Set<string> }> {
    const peopleOf = new Map<string, number[]>(live.map((op) => [op.id, personIdsOf(op)]));
    const orgOf = new Map<number, string>();
    for (const op of live) {
        for (const p of op.participants ?? []) {
            const org = (p.user as { id?: number; organizationId?: string | null } | undefined);
            if (isPersonId(p.userId) && org?.id === p.userId && org.organizationId) orgOf.set(p.userId, org.organizationId);
        }
    }
    const unplaced = [...new Set([...peopleOf.values()].flat())].filter((id) => !orgOf.has(id));
    if (unplaced.length > 0) for (const [id, org] of await readOrgsOf(unplaced, door)) orgOf.set(id, org);
    const foreign = new Set<number>();
    for (const ids of peopleOf.values()) for (const id of ids) if (orgOf.get(id) !== viewerOrg) foreign.add(id);
    const named = new Set<string>();
    for (const id of foreign) { const org = orgOf.get(id); if (org) named.add(org); }
    for (const op of live) {
        for (const l of op.logistics ?? []) if (l.fulfilledByOrgId) named.add(l.fulfilledByOrgId);
    }
    return { peopleOf, orgOf, foreign, named };
}

/**
 * The orgs an operation (as hydrated, before any reader's projection) names to a reader in `viewerOrg`. A picture's
 * filing records those not withheld from its reporter (lib/db/support/frameRelation.ts). Strict: a failed read throws.
 */
export async function orgsNamedTo(viewerOrg: string, op: HydratedOperation): Promise<Set<string>> {
    if (!viewerOrg) throw new Error('orgsNamedTo: organizationId is required');
    const { named } = await placeOperationPeople(viewerOrg, [op]);
    const own = viewerOrg.toLowerCase();
    return new Set([...named].map((id) => id.toLowerCase()).filter((id) => id !== own));
}

/**
 * A joined operation runs to its close whatever becomes of the alliance (nothing here before the close). Once it has
 * closed, an org that is not its host reads it, and adds its debrief lines, only while the debrief is open (the org's
 * lock, 14 days by default) and the two orgs are still an Active Alliance. Strict: a failed read throws.
 */
export async function allyKeepsClosedOp(viewerOrg: string, hostOrgId: string, op: DebriefLockSource, nowMs: number = Date.now()): Promise<boolean> {
    if (!viewerOrg || !hostOrgId) throw new Error('allyKeepsClosedOp: organizationId is required');
    if (viewerOrg === hostOrgId || op.status !== OperationStatus.Concluded) return true;
    if (debriefLock(op, nowMs).locked) return false;
    return allianceLives(viewerOrg, hostOrgId);
}

/** allyKeepsClosedOp over a read's operations another org hosts: their hosts asked about in one read, only for a closed op. */
async function closedOpsKept(viewerOrg: string, foreignOps: readonly HydratedOperation[]): Promise<(op: HydratedOperation) => boolean> {
    const nowMs = Date.now();
    const hosts = new Set<string>();
    for (const op of foreignOps) if (op.organizationId && op.status === OperationStatus.Concluded) hosts.add(op.organizationId);
    const lives = hosts.size === 0 ? new Set<string>() : await alliesLiveAmong(viewerOrg, hosts);
    return (op) => {
        if (!op.organizationId || op.organizationId === viewerOrg || op.status !== OperationStatus.Concluded) return true;
        return !debriefLock(op, nowMs).locked && lives.has(op.organizationId);
    };
}

/**
 * Which of these operations (each already the viewer's full projection) the reader keeps at all: the one rule of
 * projectOperationsForReader's null (an operation our own org hosts is always kept). operationReaderKeeps asks it alone
 * (the board's admission). Strict: a failed read rejects.
 */
async function readerKeepsOf<T extends HydratedOperation>(viewer: GuestReader, viewerOrg: string, ops: readonly T[], door: ReadDoor): Promise<boolean[]> {
    const hosted = (op: T): boolean => op.organizationId === viewerOrg;
    const [clientRefused, closedKept] = await Promise.all([
        ops.every(hosted) ? false : isClientCallerFailClosed(viewerOrg, viewer),
        door(() => closedOpsKept(viewerOrg, ops.filter((op) => !hosted(op)))),
    ]);
    return ops.map((op) => hosted(op) || (!clientRefused && closedKept(op)));
}

/**
 * Whether projectOperationForReader would answer this operation (the viewer's full projection) rather than null, from the
 * same rule (readerKeepsOf) and none of the projection's reads: who the people are, their labels and certificates, the
 * books preset. The board's admission verdict (lib/db/ops.ts operationBoardVerdict). Strict: a failed read rejects.
 */
export async function operationReaderKeeps(viewer: GuestReader, op: HydratedOperation): Promise<boolean> {
    const viewerOrg = viewer.organizationId;
    if (!viewerOrg) throw new Error('operationReaderKeeps: organizationId is required');
    const [keep] = await readerKeepsOf(viewer, viewerOrg, [op], readDoor(GUEST_READS_MOST));
    return keep === true;
}

/**
 * Each operation (already the viewer's full projection) as the viewer reads it: every person of another org as their guest,
 * and an operation another org hosts as its mirror. Null where the viewer may not read it at all. Strict: a failed read of
 * who the people are throws (never a name on a guess); certificates that could not be read are null on the guest.
 * `certificates: false` reads none of them: every guest's is null. A person of an org withheld from the viewer is
 * PARTNER_WITHHELD_LABEL under their key, with no certificates, and that org on the allied list is `withheld`
 * (withheldOrgsFor: one read for the whole answer, every org when it fails).
 */
export async function projectOperationsForReader<T extends HydratedOperation>(viewer: GuestReader, ops: readonly T[], opts: ReaderProjectionOptions = {}): Promise<Array<T | null>> {
    return (await readGuestsOf(viewer, ops, opts))(ops);
}

/**
 * The reads of projectOperationsForReader, apart from the copying: a caller that fills other fields of these operations
 * beside them (the list: its texts, seats, series) starts them at once and applies the answer last, to the operations as they
 * then are (the same operations, in the same order; what is read here is who they name, their hosts and their close, which
 * nothing filled beside them touches). Strict: a failed read rejects.
 */
export async function readGuestsOf<T extends HydratedOperation>(viewer: GuestReader, ops: readonly T[], opts: ReaderProjectionOptions = {}): Promise<(ops: readonly T[]) => Array<T | null>> {
    const viewerOrg = viewer.organizationId;
    if (!viewerOrg) throw new Error('projectOperationsForReader: organizationId is required');
    if (ops.length === 0) return () => [];
    // What the books preset says of the crew's pay needs none of the rest: only an operation our own org hosts may be narrowed,
    // and every one of those is kept.
    const door = opts.door ?? readDoor(GUEST_READS_MOST);
    const payRead = startRead(() => door(() => crewPayWithheldFrom(viewer, viewerOrg, ops)));
    const keeps = await readerKeepsOf(viewer, viewerOrg, ops, door);
    const live = ops.filter((_, i) => keeps[i]);

    const [{ peopleOf, orgOf, foreign, named }, payWithheld] = await Promise.all([placeOperationPeople(viewerOrg, live, door), payRead]);
    // Every org the answer names but ours, asked once; a guest of an org withheld from the reader is never labelled
    // (nothing of theirs is read) and carries no certificates.
    const withheld = await withheldOrgsFor(viewerOrg, viewer, named, door);
    const isWithheld = (orgId: string | null | undefined): boolean => !!orgId && withheld.has(orgId.toLowerCase());
    // A guest's certificates are the host's pick for that guest's org, read by the host alone. An ally reading the
    // host's operation reads none (another ally's guests' included): each is null there, as a withheld guest's is, and
    // nothing of theirs is read.
    const seats: SeatRef[] = [];
    for (const op of live) {
        if (op.organizationId !== viewerOrg) continue;
        for (const p of op.participants ?? []) {
            const org = orgOf.get(p.userId);
            if (foreign.has(p.userId) && org && op.organizationId && !isWithheld(org)) seats.push({ opId: op.id, hostOrgId: op.organizationId, userId: p.userId, orgId: org });
        }
    }
    const [certs, labels] = await Promise.all([
        opts.certificates === false ? new Map<string, GuestPerson['certifications']>() : readGuestCertificates(seats, door),
        foreign.size === 0 ? new Map<number, GuestLabel>()
            : readGuestLabels(viewerOrg, [...foreign].filter((id) => orgOf.has(id) && !isWithheld(orgOf.get(id))).map((userId) => ({ userId, orgId: orgOf.get(userId) as string })), door),
    ]);

    const asRead = (op: T, now: number): T => {
        const own = new Set<number>();
        const guests = new Map<number, GuestPerson>();
        for (const id of peopleOf.get(op.id) ?? []) {
            if (!foreign.has(id)) { own.add(id); continue; }
            if (isWithheld(orgOf.get(id))) { guests.set(id, withheldGuest(op.id, id)); continue; }
            guests.set(id, {
                key: guestKeyOf(op.id, id),
                label: labels.get(id) ?? { handle: GUEST_HANDLE_FALLBACK, orgCode: '' },
                certifications: certs.has(`${op.id}:${id}`) ? (certs.get(`${op.id}:${id}`) ?? null) : null,
            });
        }
        const mirrored = mirrorOperationForAlly(projectOperationGuests(op, own, guests), viewerOrg, own);
        const read = withheld.size === 0 ? mirrored : withholdPartnerOrgs(mirrored, isWithheld);
        return payWithheld && crewPayNarrowable(viewerOrg, read) ? withholdCrewPay(read, viewer.id, now) : read;
    };
    return (filled) => {
        const now = Date.now();
        return filled.map((op, i) => (keeps[i] ? asRead(op, now) : null));
    };
}

/** An operation the crew-pay rule may narrow: the reader's own org's, not one they are staff of (the mirror carries no money). */
const crewPayNarrowable = (viewerOrg: string, op: HydratedOperation): boolean =>
    !op.mirror && op.organizationId === viewerOrg && op.viewer?.staff !== true;

/**
 * The crew's pay on the host's own operations as the books preset lets this reader read it. A reader it narrows
 * (othersMoneyWithheldFrom: no finance:view while the Member set holds none, or could not tell) reads their own payout
 * and never another member's (lib/operations/crewPay.ts). Not narrowed: the operation's staff (the projection's verdict),
 * who choose the split and type every Custom share, so they read what they write; and the mirror, which carries no money
 * at all. The preset is read once an answer, and only when some operation in it would be narrowed.
 */
async function crewPayWithheldFrom(viewer: GuestReader, viewerOrg: string, ops: readonly HydratedOperation[]): Promise<boolean> {
    if (!ops.some((op) => crewPayNarrowable(viewerOrg, op))) return false;
    return othersMoneyWithheldFrom(viewerOrg, viewer);
}

/** One operation through projectOperationsForReader (null when the viewer may not read it). */
export async function projectOperationForReader<T extends HydratedOperation>(viewer: GuestReader, op: T, opts: ReaderProjectionOptions = {}): Promise<T | null> {
    const [out] = await projectOperationsForReader(viewer, [op], opts);
    return out ?? null;
}

/** Member ids for a viewer of this operation (a picker's answer): ours as they are, everyone else as their guest key. */
export async function guestIdsForReader(operationId: string, viewerOrg: string, ids: readonly number[]): Promise<number[]> {
    if (!viewerOrg) throw new Error('guestIdsForReader: organizationId is required');
    if (ids.length === 0) return [];
    const orgs = await readOrgsOf(ids);
    return ids.map((id) => (orgs.get(id) === viewerOrg ? id : guestKeyOf(operationId, id)));
}

/** The fields a write's answer names a member by id (a number, or a list of them for `nudged` and the like). */
const ANSWER_PERSON_IDS: ReadonlySet<string> = new Set([
    'userId', 'user_id', 'userIds', 'targetUserId', 'targetUserIds', 'nudged', 'recipientIds',
    'assignedUserId', 'assigned_user_id', 'assigneeId', 'assignee_id', 'authorId', 'author_id', 'actorId', 'actor_id',
    'assignedBy', 'assigned_by', 'doneBy', 'done_by', 'ownerId', 'owner_id', 'grantedBy', 'granted_by',
    'payoutPaidBy', 'payout_paid_by', 'fulfilledByUserId', 'fulfilled_by_user_id', 'settledBy', 'settled_by',
    'aarSubmittedBy', 'aar_submitted_by', 'createdBy', 'created_by',
]);
/** The fields a write's answer names a member by their user object ({ id, name, ... }). */
const ANSWER_PERSONS: ReadonlySet<string> = new Set(['user', 'assignedUser', 'assigned_user', 'author', 'assignee', 'applicant', 'owner', 'actor']);
const ANSWER_DEPTH = 8;

const isBag = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A write's answer as the caller may read it. Every member it names (ANSWER_PERSON_IDS, ANSWER_PERSONS) who is not of the
 * caller's org is their guest key on this operation, and a member's user object their guest's (the label, never a name): a
 * write naming a guest by key must never answer with the member behind it (operation:nudge's `nudged`, a task's or a
 * command role's row). An answer naming nobody but the caller is returned as it came, read-free. Strict: a failed read
 * throws. A user object of an org withheld from `viewer` (the session member) is PARTNER_WITHHELD_LABEL (withheldOrgsFor:
 * one read for the answer, every org when it fails; no viewer is the narrowest reader).
 */
export async function guestKeysInAnswer<T>(answer: T, operationId: string, callerOrg: string, callerId?: number, viewer?: IntelReaderSource | null): Promise<T> {
    if (!callerOrg) throw new Error('guestKeysInAnswer: organizationId is required');
    const ids = new Set<number>();
    const objectIds = new Set<number>();
    const seen = (v: unknown, depth: number): void => {
        if (depth > ANSWER_DEPTH || !v || typeof v !== 'object') return;
        if (Array.isArray(v)) { for (const x of v) seen(x, depth + 1); return; }
        for (const [k, x] of Object.entries(v)) {
            if (ANSWER_PERSON_IDS.has(k)) {
                if (isPersonId(x)) ids.add(x);
                else if (Array.isArray(x)) for (const y of x) if (isPersonId(y)) ids.add(y);
            } else if (ANSWER_PERSONS.has(k) && isBag(x) && isPersonId(x.id)) { ids.add(x.id); objectIds.add(x.id); }
            seen(x, depth + 1);
        }
    };
    seen(answer, 0);
    if (isPersonId(callerId)) ids.delete(callerId); // the caller is of their own org
    if (ids.size === 0) return answer;
    // A member of another org (their users row says so). An id with no users row names no member to hide.
    const orgs = await readOrgsOf([...ids]);
    const foreign = new Set([...ids].filter((id) => orgs.has(id) && orgs.get(id) !== callerOrg));
    if (foreign.size === 0) return answer;
    const drawn = [...foreign].filter((id) => objectIds.has(id));
    const withheld = drawn.length === 0 ? new Set<string>() : await withheldOrgsFor(callerOrg, viewer, drawn.map((id) => orgs.get(id) as string));
    const isWithheld = (id: number): boolean => withheld.has(String(orgs.get(id)).toLowerCase());
    const labels: Map<number, GuestLabel> = drawn.length === 0 ? new Map()
        : await readGuestLabels(callerOrg, drawn.filter((id) => !isWithheld(id)).map((userId) => ({ userId, orgId: orgs.get(userId) as string })));
    const keyOf = (v: unknown): unknown => (isPersonId(v) && foreign.has(v) ? guestKeyOf(operationId, v) : v);
    const swap = (v: unknown, depth: number): unknown => {
        if (depth > ANSWER_DEPTH || !v || typeof v !== 'object') return v;
        if (Array.isArray(v)) return v.map((x) => swap(x, depth + 1));
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v)) {
            if (ANSWER_PERSON_IDS.has(k)) out[k] = Array.isArray(x) ? x.map(keyOf) : keyOf(x);
            else if (ANSWER_PERSONS.has(k) && isBag(x) && isPersonId(x.id) && foreign.has(x.id)) {
                out[k] = guestUserOf(isWithheld(x.id) ? withheldGuest(operationId, x.id)
                    : { key: guestKeyOf(operationId, x.id), label: labels.get(x.id) ?? { handle: GUEST_HANDLE_FALLBACK, orgCode: '' }, certifications: null });
            } else out[k] = swap(x, depth + 1);
        }
        return out;
    };
    return swap(answer, 0) as T;
}

const RESOLVE_CAP = 1000;

/**
 * The members behind these guest keys on this operation: its roster, its seat holders and askers, and its answers (the
 * people a read shows by key). A key that names nobody there is left out (the write then refuses it as it refuses any
 * stranger); two people under one key name neither. Strict: a failed read throws.
 */
export async function resolveGuestKeys(operationId: string, hostOrgId: string, keys: readonly unknown[]): Promise<Map<number, number>> {
    if (!hostOrgId) throw new Error('resolveGuestKeys: organizationId is required');
    const want = new Set(keys.filter(isGuestKey));
    const out = new Map<number, number>();
    if (want.size === 0) return out;
    const people = new Set<number>();
    const add = (rows: unknown): void => { for (const r of (rows ?? []) as Array<{ user_id: number | null }>) if (isPersonId(r.user_id)) people.add(r.user_id); };
    const roster = await supabase.from('operation_participants').select('user_id').eq('operation_id', operationId)
        .order('user_id', { ascending: true }).limit(RESOLVE_CAP);
    handleSupabaseError({ error: roster.error, message: 'Failed to read the operation people' });
    add(roster.data);
    const seats = await supabase.from('operation_slot_assignments').select('user_id').eq('operation_id', operationId)
        .order('user_id', { ascending: true }).limit(RESOLVE_CAP);
    handleSupabaseError({ error: seats.error, message: 'Failed to read the operation people' });
    add(seats.data);
    const answers = await supabase.from('operation_intents').select('user_id').eq('organization_id', hostOrgId).eq('operation_id', operationId)
        .order('user_id', { ascending: true }).limit(RESOLVE_CAP);
    handleSupabaseError({ error: answers.error, message: 'Failed to read the operation people' });
    add(answers.data);
    const clash = new Set<number>();
    for (const id of people) {
        const k = guestKeyOf(operationId, id);
        if (!want.has(k)) continue;
        if (out.has(k)) clash.add(k);
        out.set(k, id);
    }
    for (const k of clash) out.delete(k);
    return out;
}

/** Said for a raw id that names no member of the caller's org (an ally's member, a stranger, nobody): one sentence for all. */
export const NOT_NAMED_HERE_WORDS = "That member can't be named on this operation.";

/** A string a write may name a member by: plain digits, nothing else (no sign, space, point, separator or exponent). */
const PLAIN_DIGITS = /^[0-9]+$/;
const NOT_A_TARGET = Symbol('not a target');

/**
 * A named target as the write will read it: null or undefined as they came, a guest key or a positive safe integer as it
 * is, a string of plain digits as its integer. Anything else (an array, a boolean, an object, 0, any other string) is
 * NOT_A_TARGET: PostgREST sends [4] as eq.4, Number(true) is 1, and Postgres 16 reads "0_4" as 4, so no such value is
 * read the same way by the check and by the write.
 */
function targetOf(v: unknown): unknown {
    if (v === null || v === undefined || isGuestKey(v) || isPersonId(v)) return v;
    if (typeof v === 'string' && PLAIN_DIGITS.test(v)) {
        const n = Number(v);
        if (isPersonId(n)) return n;
    }
    return NOT_A_TARGET;
}

/**
 * A write's payload with every person it names as a target read one way: a guest key is replaced by the member it names
 * on this operation, a string of plain digits by its integer, so the handler gets exactly the id that was checked. A raw
 * id must name a member of the CALLER's org: another org's member is named only by key, so a raw id of theirs, a
 * stranger's or nobody's, and any value that is neither an id nor a key, is refused in one sentence before anything is
 * written, and no answer pairs a user id with the key it hides. A key that names nobody passes as it came (the write
 * refuses it); a payload with no key and no raw id reads nothing.
 */
export async function withGuestTargets<P extends Record<string, unknown>>(operationId: string, hostOrgId: string, callerOrg: string, p: P): Promise<P> {
    if (!hostOrgId || !callerOrg) throw new Error('withGuestTargets: organizationId is required');
    const refuse = (targetUserId?: number): never => {
        throw new SecurityDenial(NOT_NAMED_HERE_WORDS, {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId: callerOrg, operationId, ...(targetUserId !== undefined ? { targetUserId } : {}) },
        });
    };
    const read = (v: unknown): unknown => { const t = targetOf(v); return t === NOT_A_TARGET ? refuse() : t; };
    const data = (p.data && typeof p.data === 'object' && !Array.isArray(p.data)) ? p.data as Record<string, unknown> : null;
    const many = Array.isArray(p.targetUserIds) ? (p.targetUserIds as unknown[]).map(read) : [];
    const splits = Array.isArray(p.splits) ? p.splits as unknown[] : [];
    const isSplit = (s: unknown): s is Record<string, unknown> => !!s && typeof s === 'object' && !Array.isArray(s);
    const splitIds = splits.map((s) => read(isSplit(s) ? s.userId : undefined));
    const target = read(p.targetUserId);
    const assignee = read(p.assigneeId);
    const assigned = read(data?.assignedUserId);
    const named = [target, assignee, assigned, ...many, ...splitIds];
    const raw = [...new Set(named.filter(isPersonId))];
    if (raw.length > 0) {
        const orgs = await readOrgsOf(raw);
        const other = raw.find((id) => orgs.get(id) !== callerOrg);
        if (other !== undefined) refuse(other);
    }
    const keys = named.filter(isGuestKey);
    const map = keys.length === 0 ? new Map<number, number>() : await resolveGuestKeys(operationId, hostOrgId, keys);
    const swap = (v: unknown): unknown => (isGuestKey(v) && map.has(v) ? map.get(v) : v);
    const out: Record<string, unknown> = { ...p };
    if ('targetUserId' in p) out.targetUserId = swap(target);
    if ('assigneeId' in p) out.assigneeId = swap(assignee);
    if (Array.isArray(p.targetUserIds)) out.targetUserIds = many.map(swap);
    if (Array.isArray(p.splits)) out.splits = splits.map((s, i) => (isSplit(s) && 'userId' in s ? { ...s, userId: swap(splitIds[i]) } : s));
    if (data && 'assignedUserId' in data) out.data = { ...data, assignedUserId: swap(assigned) };
    return out as P;
}

/**
 * A Client of the guest org never holds a seat or a place on another org's operation, nor acts on it. Checked by the
 * member's OWN org's system Client ROLE ID, whatever that role holds; an org whose Client role cannot be placed refuses
 * everyone (fail closed). A member of the host org passes (the host's own rules hold them). GUEST_IS_CLIENT, 403.
 */
export async function assertGuestNotClient(hostOrgId: string, memberOrg: string | null | undefined, member: { id?: number; roleId?: number | null }, operationId: string): Promise<void> {
    if (!hostOrgId) throw new Error('assertGuestNotClient: organizationId is required');
    if (memberOrg && memberOrg === hostOrgId) return;
    if (!memberOrg || await isClientCallerFailClosed(memberOrg, member)) {
        throw allianceRefusal(hostOrgId, 'GUEST_IS_CLIENT', { operationId, ...(isPersonId(member.id) ? { targetUserId: member.id } : {}) });
    }
}

/**
 * Whether an operation's net is one room between orgs: the caller is of another org than the host, or the host has an
 * ally on the operation, answered or still invited (a token minted while the invite waits is still live once it is
 * accepted; acceptOperationInvite closes a live net's room for the ones minted before). `other` is the org a caller's
 * label is read as. A failed read is a shared net (fail closed), `other` then unknown.
 */
export async function opNetSharing(operationId: string, hostOrgId: string, callerOrgId: string): Promise<{ shared: boolean; other: string | null }> {
    if (!hostOrgId || !callerOrgId) throw new Error('opNetSharing: organizationId is required');
    if (callerOrgId !== hostOrgId) return { shared: true, other: hostOrgId };
    const { data, error } = await supabase.from('operation_allied_orgs').select('organization_id')
        .eq('operation_id', operationId)
        .order('organization_id', { ascending: true }).limit(1);
    if (error) {
        log.warn('op net: the allies could not be read; shared, by the fallback', { organizationId: hostOrgId, operationId, code: error.code });
        return { shared: true, other: null };
    }
    const other = ((data ?? []) as Array<{ organization_id: string }>)[0]?.organization_id ?? null;
    return { shared: other !== null, other };
}

/** Orgs an operation net's name is asked for at most (its allies); a list that fills it is refused (the name withheld). */
const OP_NET_ORGS_MAX = 50;

/**
 * The caller's org withheld from any other org on the operation (its host and every ally, answered or invited), each
 * asked once as its narrowest reader (no session member), names the caller PARTNER_WITHHELD_LABEL. A failed read
 * withholds (fail closed, logged).
 */
async function withheldOnNet(operationId: string, hostOrgId: string, callerOrgId: string): Promise<boolean> {
    try {
        const { data, error } = await supabase.from('operation_allied_orgs').select('organization_id')
            .eq('operation_id', operationId)
            .order('organization_id', { ascending: true }).limit(OP_NET_ORGS_MAX);
        if (error) throw error;
        const rows = (data ?? []) as Array<{ organization_id: string }>;
        if (rows.length >= OP_NET_ORGS_MAX) throw new Error('the net\'s orgs: more than the read holds');
        const caller = callerOrgId.toLowerCase();
        const readers = [...new Set([hostOrgId, ...rows.map((r) => r.organization_id)].map((o) => o.toLowerCase()))].filter((o) => o !== caller);
        for (const org of readers) if ((await orgsWithheldFrom(org, null, [caller])).has(caller)) return true;
        return false;
    } catch (err) {
        log.warn('op net name: whether the caller\'s org is withheld could not be read; named as another org', { organizationId: callerOrgId, operationId, err });
        return true;
    }
}

/**
 * Who an operation's net shows a caller as: their LiveKit identity and name. The host's own operation: their user id and
 * own name. A shared net (opNetSharing): every caller, of whichever org, is opNetIdentityOf (never their user id) and
 * their label as the other org reads them; a read that fails names them by the fallback handle, never by name. Their org
 * withheld from another org on the operation names them PARTNER_WITHHELD_LABEL.
 */
export async function opNetPresenceFor(operationId: string, hostOrgId: string, callerOrgId: string, userId: number, ownName: string): Promise<{ identity: string; name: string }> {
    const { shared, other } = await opNetSharing(operationId, hostOrgId, callerOrgId);
    if (!shared) return { identity: String(userId), name: ownName };
    const identity = opNetIdentityOf(operationId, userId);
    if (!other) return { identity, name: GUEST_HANDLE_FALLBACK };
    if (await withheldOnNet(operationId, hostOrgId, callerOrgId)) return { identity, name: PARTNER_WITHHELD_LABEL };
    try {
        const label = (await readGuestLabels(other, [{ userId, orgId: callerOrgId }])).get(userId);
        return { identity, name: label ? guestLabelText(label) : GUEST_HANDLE_FALLBACK };
    } catch (err) {
        log.warn('op net name: the label could not be read; named by the fallback', { organizationId: callerOrgId, operationId, err });
        return { identity, name: GUEST_HANDLE_FALLBACK };
    }
}

/**
 * Operation net rooms' identities as a reader of `readerOrg` reads them (the comms board, radio:status), one users read
 * for them all: a shared net's identity (or a user id, as a token minted before the net was shared carries) read back to
 * the member, who is then their user id when of the reader's org and their guest key on that operation otherwise (never
 * a user id of another org); any other identity as it came. Aligned with `rooms`. Strict: a failed read throws.
 */
export async function opNetIdentitiesForReader(
    readerOrg: string,
    rooms: ReadonlyArray<{ operationId: string; identities: readonly string[] }>,
): Promise<string[][]> {
    if (!readerOrg) throw new Error('opNetIdentitiesForReader: organizationId is required');
    // A number past users.id's range names nobody and is never sent to the read: an unnamed participant, as it came.
    const idsOf = rooms.map((r) => r.identities.map((i) => memberIdOfIdentity(i) ?? userIdOfOpNetIdentity(r.operationId, i)));
    const people = [...new Set(idsOf.flat().filter((id): id is number => id !== null))];
    if (people.length === 0) return rooms.map((r) => [...r.identities]);
    const orgs = await readOrgsOf(people);
    return rooms.map((r, n) => r.identities.map((i, k) => {
        const id = idsOf[n][k];
        if (id === null) return i;
        return orgs.get(id) === readerOrg ? String(id) : String(guestKeyOf(r.operationId, id));
    }));
}

/**
 * A guest took a seat on the operation: alliance_guest_seat to its owner and its run staff (the live RUN deputies), in the
 * host's tenant, never the actor (lib/db/alliances/notices.ts tellGuestSeat). Only those of them who can still see the
 * operation now (ops.ts opRecipientsByOrg, the audience of every operation notice); a failed read tells nobody.
 * Best-effort: never throws.
 */
export async function tellGuestSeatTaken(g: { hostOrgId: string; operationId: string; op: { ownerId?: number; status: OperationStatus | string } }, actorUserId: number | null): Promise<number> {
    try {
        const to = new Set<number>();
        if (isPersonId(g.op.ownerId)) to.add(g.op.ownerId);
        if (RUN_GRANT_LIVE_STATUSES.includes(String(g.op.status))) for (const d of await listRunDeputies(g.hostOrgId, g.operationId)) to.add(d.userId);
        if (to.size === 0) return 0;
        // Loaded when asked for: ops.ts imports this module.
        const { opRecipientsByOrg } = await import('./ops.js');
        const seeing = (await opRecipientsByOrg(g.operationId, g.hostOrgId, [...to]))?.get(g.hostOrgId) ?? [];
        if (seeing.length === 0) return 0;
        const tab = g.op.status === OperationStatus.Active ? 'live' : 'admin';
        return await tellGuestSeat(g.hostOrgId, { operationId: g.operationId, to: seeing, actorUserId, link: operationLink(g.operationId, tab) });
    } catch (err) {
        log.warn('guest seat notice failed', { organizationId: g.hostOrgId, operationId: g.operationId, err });
        return 0;
    }
}
