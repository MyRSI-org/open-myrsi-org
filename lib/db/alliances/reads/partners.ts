// =============================================================================
// `alliance_partners?for=joint_ops|bulletins`
// =============================================================================
// The partners the caller's org may involve in one thing, scoped to that org (every read is ours: our pairs, our terms,
// our agreements), strict. api/query.ts refuses a Client by the system Client ROLE ID, gates the Alliances switch and
// decides the reader's permission per `for` before this runs.
//   - joint_ops: an Active ALLIANCE with the joint-operations term in force BOTH ways (lib/db/ops.ts assertJointOpsTerm,
//     the invite's own rule).
//   - bulletins: an Active ALLIANCE whose agreement FROM us is live and sends bulletins, with the level a copy may carry
//     (the lower of the agreement's ceiling and the org's own): shareBulletinWithAllies' own reads (readLiveAgreement,
//     the strict sharing ceiling), so the count drawn is who receives a copy.
//   - priority: an Active ALLIANCE with our partner_priority grant in force, and with `client=` that client's
//     "Flies with" mark (lib/db/alliances/priority.ts).
// Each partner is its id, name (its directory name, else the org's) and short code (orgCodeOf: its RSI id unless another
// profile names the same one, else its address). Nothing of the partner's but those three. A partner withheld from the
// reader (one of its Intelligence org subjects the reader may not open holds something above them; intelSight.ts
// readPartnerSight, Intelligence's own readers) is dropped from every list, with no row and no count, and a client's
// mark naming one is `{ withheld: true }`: no id, no name, no state.

import { supabase, handleSupabaseError } from '../../common.js';
import { chunksOf } from '../../exactReads.js';
import { getIntelSharingConfig } from '../../system.js';
import { readLiveAgreement, type FeedClient } from '../../feedScope.js';
import { escapeLikePattern, quoteFilterValue, requireUuid } from '../../../pgrest.js';
import { orgCodeOf, rsiOrgIdOf } from '../../../alliances.js';
import { intelReaderOf, type IntelReaderSource } from '../../../intelReader.js';
import { INTEL_CLEARANCE_BYPASS } from '../../../intelAccess.js';
import { HOLDER_CAP_MAX, userHoldsPermission, usersHoldingPermission } from '../../permissionHolders.js';
import { effectiveClearanceLevels } from '../../clearanceLapse.js';
import type { AlliancePartner, AlliancePartnersAnswer, PartnersFor } from '../../../alliancePartners.js';
import { activeAlliancePairs, partnersWithTermBoth } from '../terms.js';
import { priorityPartnersNow, readPartnerMark } from '../priority.js';
import { readPartnerSight, readPartnerSightEach } from './intelSight.js';
import { SEQUENCED, throughDoor, type ReadDoor, type ReadPace } from '../../readPace.js';

/** At most this many profiles are read to tell whether an RSI id is shared; a cut answer reads as shared (the address). */
const SHARED_PROBE = 50;
/** RSI ids one probe statement asks about together (one `.or()` of their ILIKE patterns). */
const PROBE_IDS = 20;
/** Rows one probe statement holds (PostgREST's ceiling); an answer that fills it is asked again one id at a time. */
const PROBE_ROWS = 1000;

interface ProbeRow { organization_id: string; rsi_org_url: string | null }

/** What ILIKE '%/orgs/<id>%' matches, in code: a case-insensitive substring (an RSI id is letters and digits only). */
const matchesRsiPattern = (url: string | null, id: string): boolean => !!url && url.toLowerCase().includes(`/orgs/${id.toLowerCase()}`);

/** An org as another org sees it: its name and short code. */
export interface Face { name: string; code: string }

/** Each org's name and code. A failed read throws. One statement at a time, or together through a list's `door`. */
export async function facesOf(orgIds: string[], door?: ReadDoor): Promise<Map<string, Face>> {
    const orgs = new Map<string, { name: string; slug: string }>();
    const profiles = new Map<string, { name: string | null; rsi: string | null }>();
    for (const chunk of chunksOf(orgIds)) {
        const [{ data: orgRows, error: orgErr }, { data: profileRows, error: profileErr }] = await throughDoor<{ data: unknown; error: unknown }>(door, [
            async () => supabase.from('organizations').select('id, name, slug').in('id', chunk).limit(chunk.length),
            async () => supabase.from('org_directory_profiles')
                .select('organization_id, display_name, rsi_org_url').in('organization_id', chunk).limit(chunk.length),
        ]);
        handleSupabaseError({ error: orgErr, message: 'Failed to read the partners' });
        handleSupabaseError({ error: profileErr, message: 'Failed to read the partners' });
        for (const o of (orgRows ?? []) as Array<{ id: string; name: string | null; slug: string | null }>) {
            orgs.set(o.id, { name: o.name ?? '', slug: o.slug ?? '' });
        }
        for (const p of (profileRows ?? []) as Array<{ organization_id: string; display_name: string | null; rsi_org_url: string | null }>) {
            profiles.set(p.organization_id, { name: p.display_name, rsi: p.rsi_org_url });
        }
    }
    const shared = new Set<string>();
    const rsiIds = new Set([...profiles.values()].map((p) => rsiOrgIdOf(p.rsi)).filter((id): id is string => !!id));
    // The shared-RSI probe: an id is shared when two profiles name it, or when its pattern finds SHARED_PROBE rows or more.
    // One statement asks about PROBE_IDS ids together (a directory page of 24 orgs was 24 statements one after another), and
    // each id is judged on the rows its own pattern matches, as a statement of its own would have found them. An answer that
    // fills PROBE_ROWS may be cut, so that chunk is asked again one id at a time. One statement at a time; with a list's
    // door, in ONE of its places, so the door's count of what is in flight holds.
    const judge = (id: string, rows: readonly ProbeRow[]): void => {
        const naming = new Set(rows.filter((r) => rsiOrgIdOf(r.rsi_org_url) === id).map((r) => r.organization_id));
        if (naming.size > 1 || rows.length >= SHARED_PROBE) shared.add(id);
    };
    const probeOne = async (id: string): Promise<void> => {
        const { data, error } = await supabase.from('org_directory_profiles').select('organization_id, rsi_org_url')
            .ilike('rsi_org_url', `%/orgs/${escapeLikePattern(id)}%`).limit(SHARED_PROBE);
        handleSupabaseError({ error, message: 'Failed to read the partners' });
        judge(id, (data ?? []) as ProbeRow[]);
    };
    const probe = async (): Promise<void> => {
        for (const chunk of chunksOf([...rsiIds], PROBE_IDS)) {
            const tree = chunk.map((id) => `rsi_org_url.ilike.${quoteFilterValue(`%/orgs/${escapeLikePattern(id)}%`)}`).join(',');
            const { data, error } = await supabase.from('org_directory_profiles').select('organization_id, rsi_org_url')
                .or(tree).limit(PROBE_ROWS);
            handleSupabaseError({ error, message: 'Failed to read the partners' });
            const rows = (data ?? []) as ProbeRow[];
            if (rows.length >= PROBE_ROWS) {
                for (const id of chunk) await probeOne(id);
                continue;
            }
            for (const id of chunk) judge(id, rows.filter((r) => matchesRsiPattern(r.rsi_org_url, id)));
        }
    };
    if (rsiIds.size > 0) await (door ? door(probe) : probe());
    const out = new Map<string, Face>();
    for (const id of orgIds) {
        const org = orgs.get(id);
        if (!org) continue; // an org gone between the reads is no partner
        const profile = profiles.get(id);
        const name = (profile?.name ?? '').trim() || org.name.trim() || org.slug;
        out.set(id, { name, code: orgCodeOf({ slug: org.slug, rsiOrgUrl: profile?.rsi ?? null }, shared) });
    }
    return out;
}

/** The partners with joint operations both ways, ascending by id. */
async function jointOpsPartners(org: string): Promise<Array<{ orgId: string }>> {
    const held = await partnersWithTermBoth(org, 'joint_ops');
    const received = new Set(held.received);
    return held.granted.filter((id) => received.has(id)).map((orgId) => ({ orgId }));
}

/** The partners a bulletin of ours is copied to, each with the level a copy may carry, ascending by id. */
async function bulletinPartners(org: string): Promise<Array<{ orgId: string; ceiling: number }>> {
    const config = await getIntelSharingConfig(org, { strict: true });
    const raw = (config as { maxShareableClearance?: unknown } | null)?.maxShareableClearance;
    const orgCeiling = typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
    const client = supabase as unknown as FeedClient;
    const out: Array<{ orgId: string; ceiling: number }> = [];
    for (const pair of await activeAlliancePairs(org)) {
        const partner = pair.org_a_id === org ? pair.org_b_id : pair.org_b_id === org ? pair.org_a_id : null;
        if (!partner || partner === org) continue;
        const agreement = await readLiveAgreement(client, org, pair.id, partner);
        if (!agreement || !agreement.sendBulletins) continue;
        out.push({ orgId: partner, ceiling: Math.min(agreement.ceiling, orgCeiling) });
    }
    return out.sort((a, b) => (a.orgId < b.orgId ? -1 : a.orgId > b.orgId ? 1 : 0));
}

/** The orgs among these faces withheld from the reader (readPartnerSight, our org's Intelligence), at `pace`. Strict. */
async function withheldOf(org: string, viewer: IntelReaderSource | null | undefined, faces: ReadonlyMap<string, Face>, pace?: ReadPace): Promise<Set<string>> {
    if (faces.size === 0) return new Set();
    return (await readPartnerSight(org, intelReaderOf(viewer), [...faces].map(([orgId, face]) => ({ orgId, ...face })), pace)).withheld;
}

/**
 * The orgs among these withheld from the reader, partner or not: each one's face (facesOf, the words its Intelligence
 * subject is filed under), then readPartnerSight, Intelligence's own readers. The directory, the request writer, the
 * joint-op invite, the partner stock read and the v15 relationships list ask it, so one rule decides them all. Ids are
 * lowercased (the answer's are too); our own org and an org with no face (gone, or never there) are never withheld, as
 * there is nothing of it to name. A viewer who cannot be placed is the narrowest reader (intelReaderOf), so it fails
 * closed. Strict: a failed read throws.
 */
/** An org the platform has taken offline: suspended by the operator, or its subscription suspended or deleted (the tenant
 *  gate's rule, lib/context.ts). No row at all is offline too. */
export function orgOffline(row: { suspended_at?: string | null; subscription_status?: string | null } | null | undefined): boolean {
    return !row || row.suspended_at != null || row.subscription_status === 'suspended' || row.subscription_status === 'deleted';
}

/** Is `orgId` offline (orgOffline)? The request and message writers refuse one in words. A failed read throws. */
export async function orgIsOffline(orgId: string): Promise<boolean> {
    const { data, error } = await supabase.from('organizations').select('suspended_at, subscription_status').eq('id', orgId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the org' });
    return orgOffline(data as { suspended_at?: string | null; subscription_status?: string | null } | null);
}

export async function orgsWithheldFrom(organizationId: string, viewer: IntelReaderSource | null | undefined, orgIds: readonly string[], door?: ReadDoor): Promise<Set<string>> {
    if (!organizationId) throw new Error('orgsWithheldFrom: organizationId is required');
    const org = requireUuid(organizationId, 'organizationId').toLowerCase();
    const ids = [...new Set(orgIds.map((id) => requireUuid(id, 'orgId').toLowerCase()))].filter((id) => id !== org).sort();
    if (ids.length === 0) return new Set();
    const faces = await facesOf(ids, door);
    // Under a list's door the sight holds ONE place, so it reads one statement at a time there: at once, each unlisted
    // subject's reads would be in flight together inside that one place, past what the door counts.
    return door ? door(() => withheldOf(org, viewer, faces, SEQUENCED)) : withheldOf(org, viewer, faces);
}

/** orgsWithheldFrom for one org id (a uuid the caller has checked): the writers that take one ask it whatever their own pair
 *  read finds, then answer a withheld org as they answer a stranger. Strict. */
export async function orgWithheldFrom(organizationId: string, viewer: IntelReaderSource | null | undefined, orgId: string): Promise<boolean> {
    return (await orgsWithheldFrom(organizationId, viewer, [orgId])).has(orgId.toLowerCase());
}

/** Members one users or caveats read asks about at once. */
const MEMBER_CHUNK = 100;
/** A caveats read that fills this page is refused rather than cut. */
const CAVEAT_PAGE = 1000;
const isMemberId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** Of these members, those holding intel:manage exactly (a saturated list asks after the rest one by one). Strict. */
async function intelManagersAmong(org: string, ids: readonly number[]): Promise<Set<number>> {
    const { ids: holders, saturated } = await usersHoldingPermission(org, 'intel:manage', { cap: HOLDER_CAP_MAX, match: { anyOf: [INTEL_CLEARANCE_BYPASS] } });
    const held = new Set(holders);
    const out = new Set(ids.filter((id) => held.has(id)));
    if (saturated) {
        for (const id of ids) {
            if (!out.has(id) && await userHoldsPermission(org, id, 'intel:manage', { match: { anyOf: [INTEL_CLEARANCE_BYPASS] } })) out.add(id);
        }
    }
    return out;
}

/**
 * Each of our members as the Intelligence reader they are (intelReaderOf's source), in order: their clearance as it
 * reads, the caveats they hold and whether they hold intel:manage. One who is not ours reads as the narrowest reader.
 * Strict: a failed read throws, and a caveats page that fills is refused rather than cut.
 */
async function memberReadersOf(org: string, ids: readonly number[]): Promise<IntelReaderSource[]> {
    const members = new Map<number, { clearanceId: number | null; reviewedAt: string | null }>();
    const held = new Map<number, Array<{ id: number }>>();
    for (const chunk of chunksOf([...ids], MEMBER_CHUNK)) {
        const { data, error } = await supabase.from('users').select('id, clearance_level_id, clearance_reviewed_at')
            .eq('organization_id', org).in('id', chunk).order('id', { ascending: true }).limit(MEMBER_CHUNK);
        handleSupabaseError({ error, message: 'Failed to read the members' });
        const ours = (data ?? []) as Array<{ id: number; clearance_level_id: number | null; clearance_reviewed_at: string | null }>;
        for (const u of ours) members.set(u.id, { clearanceId: isMemberId(u.clearance_level_id) ? u.clearance_level_id : null, reviewedAt: u.clearance_reviewed_at ?? null });
        if (ours.length === 0) continue;
        const { data: caveats, error: caveatErr } = await supabase.from('user_limiting_markers').select('user_id, marker_id')
            .in('user_id', ours.map((u) => u.id)).order('user_id', { ascending: true }).order('marker_id', { ascending: true }).limit(CAVEAT_PAGE);
        handleSupabaseError({ error: caveatErr, message: 'Failed to read the members\' caveats' });
        const rows = (caveats ?? []) as Array<{ user_id: number; marker_id: number }>;
        if (rows.length >= CAVEAT_PAGE) throw new Error('memberReadersOf: the caveats did not end');
        for (const r of rows) held.set(r.user_id, [...(held.get(r.user_id) ?? []), { id: r.marker_id }]);
    }
    const ladder = [...new Set([...members.values()].map((m) => m.clearanceId).filter(isMemberId))];
    const levels = new Map<number, number>();
    if (ladder.length > 0) {
        const { data, error } = await supabase.from('security_clearances').select('id, level')
            .eq('organization_id', org).in('id', ladder).order('id', { ascending: true }).limit(ladder.length);
        handleSupabaseError({ error, message: 'Failed to read the clearances' });
        for (const c of (data ?? []) as Array<{ id: number; level: number | null }>) levels.set(c.id, Number(c.level) || 0);
    }
    const effective = await effectiveClearanceLevels(org, ids.map((id) => {
        const m = members.get(id);
        return { level: m?.clearanceId != null ? (levels.get(m.clearanceId) ?? 0) : 0, reviewedAt: m?.reviewedAt ?? null };
    }));
    const managers = await intelManagersAmong(org, ids.filter((id) => members.has(id)));
    return ids.map((id, n) => (members.has(id)
        ? { id, permissions: managers.has(id) ? [INTEL_CLEARANCE_BYPASS] : [], clearanceLevel: { level: effective[n] }, limitingMarkers: held.get(id) ?? [] }
        : {}));
}

/**
 * Of these members of ours, those `orgId` is withheld from, each read as the reader they are (memberReadersOf), by
 * orgsWithheldFrom's rule: its face, then readPartnerSight's. Its face and subjects are read once, and no member is read
 * at all when it has no subject on file; our own org and an org with no face are withheld from nobody. Strict: a failed
 * read throws (a message is then owed to nobody, never to a wider audience).
 */
export async function orgWithheldFromMembers(organizationId: string, orgId: string, memberIds: readonly number[]): Promise<Set<number>> {
    if (!organizationId) throw new Error('orgWithheldFromMembers: organizationId is required');
    const org = requireUuid(organizationId, 'organizationId').toLowerCase();
    const other = requireUuid(orgId, 'orgId').toLowerCase();
    const ids = [...new Set(memberIds.filter(isMemberId))];
    if (ids.length === 0 || other === org) return new Set();
    const face = (await facesOf([other])).get(other);
    if (!face) return new Set();
    const each = await readPartnerSightEach(org, [{ orgId: other, ...face }], async () => (await memberReadersOf(org, ids)).map(intelReaderOf));
    return each === null ? new Set() : new Set(ids.filter((_, n) => each[n].has(other)));
}

/**
 * The partners we grant partner priority to now, ascending by id, and with `client` that client's mark (our tenant's
 * alliance_partner_clients row; a user of another org reads as unmarked). A partner withheld from the reader is not
 * listed, and a mark naming one is `{ withheld: true }` alone.
 */
async function priorityPartners(org: string, viewer: IntelReaderSource | null | undefined, client: number | undefined): Promise<AlliancePartnersAnswer> {
    const inForce = await priorityPartnersNow(org);
    const mark = client === undefined ? null : await readPartnerMark(org, client);
    const faces = await facesOf([...new Set([...inForce, ...(mark === null ? [] : [mark])])].sort());
    const withheld = await withheldOf(org, viewer, faces);
    const partners: AlliancePartner[] = [...faces].filter(([orgId]) => inForce.has(orgId) && !withheld.has(orgId)).map(([orgId, face]) => ({ orgId, ...face }));
    if (client === undefined) return { for: 'priority', partners };
    if (mark === null) return { for: 'priority', partners, fliesWith: null };
    return { for: 'priority', partners, fliesWith: withheld.has(mark) ? { withheld: true } : { orgId: mark, inForce: inForce.has(mark) } };
}

/** `alliance_partners?for=` for the viewer in the caller's org (`client`: priority only). Strict: any failed read throws. */
export async function readAlliancePartners(
    organizationId: string, viewer: IntelReaderSource | null | undefined, forWhat: PartnersFor, opts: { client?: number } = {},
): Promise<AlliancePartnersAnswer> {
    if (!organizationId) throw new Error('readAlliancePartners: organizationId is required');
    const org = requireUuid(organizationId, 'organizationId');
    if (forWhat === 'priority') return priorityPartners(org, viewer, opts.client);
    const rows: Array<{ orgId: string; ceiling?: number }> = forWhat === 'joint_ops' ? await jointOpsPartners(org) : await bulletinPartners(org);
    const faces = await facesOf(rows.map((r) => r.orgId));
    const withheld = await withheldOf(org, viewer, faces);
    const partners: AlliancePartner[] = [];
    for (const r of rows) {
        const face = faces.get(r.orgId);
        if (!face || withheld.has(r.orgId)) continue;
        partners.push(r.ceiling === undefined ? { orgId: r.orgId, ...face } : { orgId: r.orgId, ...face, ceiling: r.ceiling });
    }
    return { for: forWhat, partners };
}
