// =============================================================================
// The sharing agreement's writers
// =============================================================================
// Our OUTBOUND agreement with one partner (alliance_sharing): what our feed sends them, at what ceiling. Three acts, each
// on alliance:sign (api/services.ts), each for a partner the caller's org holds an Active ALLIANCE with (another org's
// pair, a Neutral or Rival standing, a request or an ended alliance is ONE 404, RECORD_GONE, a SecurityDenial):
//   - signSharing: the first signature, or a fresh one after a withdrawal. Refused while our reading of them is
//     Avoid. The signer is the session's member.
//   - Avoid holds: holdAvoidBeforeRaise (the org's ceiling raised) holds an Avoid partner's agreement ceiling at the
//     ceiling before the raise, so nothing widens what they receive.
//   - setSharing: what we send (the four kinds, the report words, the ceiling, never above the org's own sharing ceiling),
//     built from an allowlist, never a spread; while our reading of them is Avoid, only a narrowing (READING_AVOID). An unsigned agreement stays unsigned; a live one is signed again by the
//     setter (an inherited one becomes ours). None, or a withdrawn one, is NO_AGREEMENT: sign first.
//   - withdrawSharing: both keys revoked FIRST, then both agreements withdrawn; the rows and the ledger kept; the alliance stays Active. Both orgs' signers and
//     intel:manage holders are told (alliance_sharing_withdrawn, notices.ts), never the member who withdrew it.
// Each goes on BOTH timelines and is signalled id-only to both orgs (alliance_update, kind `sharing`).
// diplomatic_events' CHECK has no sharing word (no migration in this slice): each logs `alliance_type_changed` with the
// standing unchanged and `sharing` in the payload.

import { supabase, handleSupabaseError, broadcastToOrg } from '../common.js';
import { requireUuid } from '../../pgrest.js';
import { INTEL_WORDS, type IntelWord } from '../../intelVocab.js';
import { SHARING_CEILING_MAX, SHARING_CEILING_MIN } from '../../alliances.js';
import { logDiplomaticEvent } from '../diplomacy.js';
import { type AllianceCredentialRow } from '../alliances.js';
import { tellSharingWithdrawn } from './notices.js';
import { endAllianceTerms } from './terms.js';
import { chunksOf } from '../exactReads.js';
const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** The refusals in words this module adds to ALLIANCE_WORDS' codes. */
export const SHARING_WORDS = {
    SCOPE_SHAPE: 'Choose what to share: advisories, reports, bulletins and places on or off, the report words and a ceiling.',
    WORDS: 'Report words are hostile, caution, watch, unknown, clear and trusted.',
    CEILING: 'The ceiling is a clearance level from 0 to 10.',
    ACCEPT_UP_TO: 'Accept up to is a clearance level from 0 to 10.',
    CEILING_ABOVE: "The ceiling can't be above your org's own sharing ceiling.",
} as const;

/** What a scope write may change: the columns, by their wire names. */
export interface ScopePatch {
    send_advisories?: boolean;
    send_reports?: boolean;
    send_bulletins?: boolean;
    send_places?: boolean;
    report_words?: IntelWord[];
    ceiling?: number;
}
const SCOPE_FIELDS: ReadonlyArray<readonly [string, keyof ScopePatch]> = [
    ['sendAdvisories', 'send_advisories'], ['sendReports', 'send_reports'], ['sendBulletins', 'send_bulletins'],
    ['sendPlaces', 'send_places'], ['reportWords', 'report_words'], ['ceiling', 'ceiling'],
];

/**
 * The scope a client sent, rebuilt field by field from the allowlist (anything else is ignored, never spread). Words are
 * deduped into the vocabulary's order. A ceiling above `orgCeiling` is refused in words, never cut.
 */
export function cleanScope(raw: unknown, orgCeiling: number): ScopePatch {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(SHARING_WORDS.SCOPE_SHAPE);
    const src = raw as Record<string, unknown>;
    const out: ScopePatch = {};
    for (const [wire, col] of SCOPE_FIELDS) {
        const v = src[wire];
        if (v === undefined) continue;
        if (col === 'report_words') {
            if (!Array.isArray(v) || !v.every((w) => typeof w === 'string' && (INTEL_WORDS as readonly string[]).includes(w))) throw new Error(SHARING_WORDS.WORDS);
            out.report_words = INTEL_WORDS.filter((w) => (v as string[]).includes(w));
        } else if (col === 'ceiling') {
            if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < SHARING_CEILING_MIN || v > SHARING_CEILING_MAX) throw new Error(SHARING_WORDS.CEILING);
            if (v > orgCeiling) throw new Error(SHARING_WORDS.CEILING_ABOVE);
            out.ceiling = v;
        } else {
            if (typeof v !== 'boolean') throw new Error(SHARING_WORDS.SCOPE_SHAPE);
            out[col] = v;
        }
    }
    return out;
}

type AlliedPair = AllianceCredentialRow;

/** The org's own outbound ceiling (intelSharingConfig.maxShareableClearance, 0 when unset), at most SHARING_CEILING_MAX. */
async function orgCeilingOf(orgId: string): Promise<number> {
    const { data, error } = await supabase.from('settings').select('value')
        .eq('organization_id', orgId).eq('key', 'intelSharingConfig').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the sharing ceiling' });
    const n = ((data as { value?: { maxShareableClearance?: unknown } } | null)?.value)?.maxShareableClearance;
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? Math.min(n, SHARING_CEILING_MAX) : 0;
}

// ── Avoid holds what a partner receives ──────────────────────────────────────────────────────────
// Nothing widens what a partner we read as Avoid receives, by any route. A partner receives at most the LOWER of our agreement's ceiling and the org's own (feedScope.ts ceilingOf; the bulletin
// copy the same), and under Avoid the agreement only narrows (setSharing) and is never signed (signSharing). The org's own ceiling raised over an agreement that stands above the ceiling before
// the raise is held there: every Avoid partner's agreement, FIRST, then the raise. Setting Avoid writes nothing, so an Avoid lifted with no raise between leaves the agreement as signed; a hold
// made by a raise stays when Avoid lifts (no column keeps the signed ceiling apart). A raise racing a new Avoid lands as raise-then-Avoid. Caveats: an Avoid partner receives no caveated record
// (feedScope.ts decideRecord) and no caveated page through a wiki-pages term (pages.ts pageTermOf), so a caveat made to travel cannot widen them either. Never told to the partner and never on
// a timeline: our reading is private. Our own channel hears it, id-only.

/** Avoid readings read per page (keyset on the partner id; PostgREST's cut is never the end). */
const AVOID_PAGE = 1000;

/** Every org we read as Avoid. A failed read throws. */
async function avoidPartnersOf(orgId: string): Promise<string[]> {
    const out: string[] = [];
    let after: string | null = null;
    for (;;) {
        let q = supabase.from('diplomatic_health_ratings').select('target_org_id').eq('organization_id', orgId).eq('reading', 'avoid');
        if (after !== null) q = q.gt('target_org_id', after);
        const { data, error } = await q.order('target_org_id', { ascending: true }).limit(AVOID_PAGE);
        handleSupabaseError({ error, message: 'Failed to read our readings' });
        const page = ((data ?? []) as Array<{ target_org_id: string }>).map((r) => r.target_org_id);
        if (page.length === 0) return out;
        const last = page[page.length - 1];
        if (after !== null && !(last > after)) throw new Error('Failed to read our readings');
        out.push(...page);
        after = last;
    }
}

/** Our agreements with `partners` held at `ceiling` where they stand above it (any state; updated_at moves, so a set racing
 *  this one is RECORD_GONE). Returns how many were held. A failed write throws. */
async function holdCeilings(orgId: string, partners: readonly string[], ceiling: number): Promise<number> {
    let held = 0;
    const now = new Date().toISOString();
    for (const chunk of chunksOf([...partners])) {
        const { data, error } = await supabase.from('alliance_sharing').update({ ceiling, updated_at: now })
            .eq('organization_id', orgId).in('partner_org_id', chunk).gt('ceiling', ceiling).select('id, alliance_id');
        handleSupabaseError({ error, message: 'Failed to hold the sharing agreement' });
        for (const r of (data ?? []) as Array<{ alliance_id: string | null }>) {
            held += 1;
            const allianceId = r.alliance_id;
            if (allianceId) await broadcastToOrg(orgId, 'alliance_update', { allianceId, kind: 'sharing' });
        }
    }
    return held;
}

/** The org's ceiling about to become `next`: when that is a raise, every Avoid partner's agreement is held at the ceiling
 *  before it. Call it BEFORE the new ceiling is written; a failure throws and the raise must not be written. */
export async function holdAvoidBeforeRaise(organizationId: string, next: number): Promise<number> {
    if (!organizationId) throw new Error('holdAvoidBeforeRaise: organizationId is required');
    const orgId = requireUuid(organizationId, 'organizationId');
    const before = await orgCeilingOf(orgId);
    if (!(Math.min(next, SHARING_CEILING_MAX) > before)) return 0;
    const partners = await avoidPartnersOf(orgId);
    return partners.length === 0 ? 0 : holdCeilings(orgId, partners, before);
}

/** Both timelines and both channels, id-only. */
async function told(orgId: string, partner: string, pair: AlliedPair, sharing: 'signed' | 'changed' | 'withdrawn', actorUserId: number | null): Promise<void> {
    const payload = { fromType: 'Alliance', toType: 'Alliance', sharing, changedBy: orgId };
    await logDiplomaticEvent(orgId, partner, 'alliance_type_changed', actorUserId, payload);
    await logDiplomaticEvent(partner, orgId, 'alliance_type_changed', null, payload);
    await broadcastToOrg(orgId, 'alliance_update', { allianceId: pair.id, kind: 'sharing' });
    await broadcastToOrg(partner, 'alliance_update', { allianceId: pair.id, kind: 'sharing' });
}

/**
 * Both agreements withdrawn once the pair's credentials are. The rows and the ledger stay and the alliance stays Active; the
 * intelligence exchange ends both ways with them; a line on BOTH timelines (changedBy the acting org, its member on our
 * line), both orgs signalled, and both orgs' signers and intel officers told, never the member who acted. Signing again (each
 * side its own) issues a fresh pair.
 */
export async function endSharingBothWays(pair: AllianceCredentialRow, actingOrgId: string, actorUserId: number | null): Promise<void> {
    if (!actingOrgId) throw new Error('endSharingBothWays: organizationId is required');
    if (actingOrgId !== pair.org_a_id && actingOrgId !== pair.org_b_id) throw new Error('endSharingBothWays: the acting org is not of this pair');
    const partner = actingOrgId === pair.org_a_id ? pair.org_b_id : pair.org_a_id;
    const actor = isId(actorUserId) ? actorUserId : null;
    const now = new Date().toISOString();
    const { error } = await supabase.from('alliance_sharing').update({ state: 'withdrawn', withdrawn_at: now, updated_at: now })
        .eq('alliance_id', pair.id).in('organization_id', [pair.org_a_id, pair.org_b_id]).in('state', ['unsigned', 'live']);
    handleSupabaseError({ error, message: 'Failed to withdraw the sharing agreement' });
    // The intelligence exchange rides on the agreements, so it ends both ways with them.
    await endAllianceTerms(pair.id, pair.org_a_id, pair.org_b_id, actingOrgId, actor, 'intel_exchange');
    await told(actingOrgId, partner, pair, 'withdrawn', actor);
    // Both orgs' signers and intel officers, generic (no scope, no reason); never the member who withdrew it.
    await tellSharingWithdrawn(actingOrgId, { allianceId: pair.id, partnerOrgId: partner, actorUserId: actor });
}
