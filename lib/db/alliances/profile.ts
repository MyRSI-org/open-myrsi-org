// =============================================================================
// Our face, the one profile and the ladder
// =============================================================================
// `org_directory_profiles` is the ONE profile: the directory card other orgs read and the name printed in partners'
// consoles. Our face holds the two switches alone (`alliance:update_profile`: Listed to other orgs, Accept approaches); a
// payload naming a face field is refused in words (FACE_KEYS), every other key ignored.
//
// The ladder: unlisted, listed to other orgs (is_listed), public on the open web. Nothing climbs it for an org.
//   - a first save (no row) creates the row UNLISTED whatever it asked (is_listed's default is false, 035);
//   - the public rung's switch is refused over an unlisted card (assertPublicRungStep, called by updatePublicPageConfig);
//   - unlisting the card while the org stands on the public rung is ONE act stepping both down: the page's Listed switch
//     first (a narrowing), then the card.
// `member_count_display` is never written (the count is the roster's). Every write is the caller's org (the dispatcher
// forces organizationId; alliance:update_profile is alliance:manage and the alliance: namespace is Client-refused by
// the system Client ROLE ID). No id comes from the wire. Each write runs afterBrandingWrite (the page, /orgs, document
// and manifest caches; members told), and signals our channel id-less (`alliance_update`, kind `profile`), partners too
// (`partner_face`) when the card's listing moved. Strict readers: a failed read throws (the caller answers
// Unavailable), never a confident default.

import { supabase, handleSupabaseError, broadcastToOrg, isModuleOn } from '../common.js';
import { invalidatePublicOrgs, invalidatePublicPage } from '../publicCaches.js';
import { afterBrandingWrite, assertBrandingMoved, syncDirectoryCopy, writeSettingsBlobAtRev } from '../brandIdentity.js';
import { orgShownNamesOf } from '../orgShownName.js';
import { ALLIANCES_ON_EMBED, ALLIANCES_ON_FILTER } from './alliancesOnFilter.js';
import { RenderableDenial } from '../../errors.js';
import { BadRequest } from '../../../api/actions/badRequest.js';
import { ALLIANCE_WORDS } from '../../alliances.js';
import {
    FACE_FOCUS_LENGTH_MAX, FACE_FOCUS_MAX, FACE_KEYS, FACE_KEYS_WORDS, FACE_NAME_MAX,
    faceConsequences, isFaceTakeDown, publicBlockOf, recruitmentOf, rungOf, typedCountLine,
    type FaceCounts, type OurFace, type OurFaceFields, type OurFaceSaved, type PublicBlock,
} from '../../allianceFace.js';
import type { PublicPageConfig } from '../../../types.js';

/** org_directory_profiles as Our face reads it. */
interface FaceRow {
    organization_id: string;
    display_name: string;
    description: string | null;
    logo_url: string | null;
    banner_url: string | null;
    focus_areas: string[] | null;
    recruitment_status: string | null;
    is_listed: boolean | null;
    rsi_org_url: string | null;
    discord_invite_url: string | null;
    accepts_diplomatic_messages: boolean;
    member_count_display: number | null;
}
const FACE_COLS = 'organization_id, display_name, description, logo_url, banner_url, focus_areas, recruitment_status, is_listed, rsi_org_url, discord_invite_url, accepts_diplomatic_messages, member_count_display';

function requireOrg(fn: string, organizationId: string): void {
    if (!organizationId || typeof organizationId !== 'string') throw new Error(`${fn}: organizationId is required`);
}

/** One of the ladder's refusals in words (ALLIANCE_WORDS), ids only in `fields`. */
function ladderRefusal(organizationId: string, code: PublicBlock): RenderableDenial {
    const spec = ALLIANCE_WORDS[code];
    return new RenderableDenial(spec.words, {
        auditEvent: 'alliance.write.refused',
        outcome: 'refused',
        clientCode: code,
        httpStatus: spec.status,
        fields: { organizationId },
    });
}

const PUBLIC_WORDS: Readonly<Record<PublicBlock, string>> = Object.freeze({
    PUBLIC_NEEDS_CARD: ALLIANCE_WORDS.PUBLIC_NEEDS_CARD.words,
});

// ── The fields ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Trim and cut; empty is null. */
export function clampText(value: unknown, max: number): string | null {
    if (typeof value !== 'string') return null;
    return value.trim().slice(0, max) || null;
}

/** Focus areas: text only, each trimmed and cut, the same word once (the first spelling), at most FACE_FOCUS_MAX. */
export function cleanFocus(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        const area = clampText(item, FACE_FOCUS_LENGTH_MAX);
        if (!area || seen.has(area.toLowerCase())) continue;
        seen.add(area.toLowerCase());
        out.push(area);
        if (out.length >= FACE_FOCUS_MAX) break;
    }
    return out;
}

// ── Strict reads ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Our profile row, or null when none was ever saved. A failed read throws. */
async function readFaceRow(organizationId: string): Promise<FaceRow | null> {
    const { data, error } = await supabase.from('org_directory_profiles').select(FACE_COLS)
        .eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the directory profile' });
    return (data as FaceRow | null) ?? null;
}

/** The public page's two switches, each its own decision. A failed read throws. */
async function readPageSwitches(organizationId: string): Promise<{ published: boolean; listed: boolean; config: PublicPageConfig | null }> {
    const { data, error } = await supabase.from('settings').select('value')
        .eq('organization_id', organizationId).eq('key', 'publicPageConfig').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the public page' });
    const raw = (data as { value: unknown } | null)?.value;
    const config = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as PublicPageConfig : null;
    return { published: config?.enabled === true, listed: config?.listed === true, config };
}

/** An exact count, or a throw. */
async function exactCount(what: string, run: () => PromiseLike<{ count: number | null; error: unknown }>): Promise<number> {
    const { count, error } = await run();
    handleSupabaseError({ error: error as never, message: `Failed to count ${what}` });
    if (typeof count !== 'number') throw new Error(`Failed to count ${what}`);
    return count;
}

/** The consequences' counts, each exact. */
async function faceCountsOf(organizationId: string): Promise<FaceCounts> {
    // The Directory's own rule: listed, not ours, and Alliances on for that org, in SQL, so these counts are the
    // Directory's totals whoever reads them.
    const listed = () => supabase.from('org_directory_profiles').select(`organization_id, ${ALLIANCES_ON_EMBED}`, { count: 'exact', head: true })
        .eq('is_listed', true).neq('organization_id', organizationId)
        .or(ALLIANCES_ON_FILTER, { referencedTable: 'organizations' });
    const [listedOthers, recruitingOthers, partners] = await Promise.all([
        exactCount('the listed orgs', () => listed()),
        exactCount('the recruiting orgs', () => listed().eq('recruitment_status', 'Open')),
        exactCount('the partners', () => supabase.from('org_alliances').select('id', { count: 'exact', head: true })
            .eq('status', 'Active').or(`org_a_id.eq.${organizationId},org_b_id.eq.${organizationId}`)),
    ]);
    return { listedOthers, recruitingOthers, partners };
}

// ── The ladder's writes ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The public rung's step: turning the page's Listed switch on is refused in words while our card is not listed to other orgs, unless Alliances is off (then no card is
 * needed). A page already on that switch keeps saving (an org an upgrade left listed on the page alone is told by the uplift, not locked out of its page); turning it off
 * is always open.
 */
export async function assertPublicRungStep(organizationId: string, nextListed: boolean): Promise<void> {
    if (!nextListed) return;
    requireOrg('assertPublicRungStep', organizationId);
    const page = await readPageSwitches(organizationId);
    if (page.listed) return;
    // Alliances off: the org is in no Directory, and the public rung follows Branding's switch alone.
    if (!(await isModuleOn(organizationId, 'alliances'))) return;
    const row = await readFaceRow(organizationId);
    if (row?.is_listed === true) return;
    throw ladderRefusal(organizationId, 'PUBLIC_NEEDS_CARD');
}

/** The page's Listed switch off, when it is on: the first half of stepping down from public (a narrowing only), by the
 *  revision compare-and-set (it lands only over the blob it read, so it can never undo an identity save or the move). Once it
 *  lands, the page projection and every /orgs listing are dropped here at once, so a card write that then fails does not
 *  leave the org listed on this process for the snapshot's TTL. */
async function stepPublicDown(organizationId: string): Promise<boolean> {
    const { wrote } = await writeSettingsBlobAtRev(organizationId, 'publicPageConfig',
        (page) => (page.listed === true ? { ...page, listed: false } : null));
    if (!wrote) return false;
    invalidatePublicPage(organizationId);
    invalidatePublicOrgs();
    await broadcastToOrg(organizationId, 'settings_update', {});
    return true;
}

/**
 * After a switch write: every Branding cache dropped and members told (afterBrandingWrite); when the card's listing moved
 * (or the card was first made), partners too, since an org whose request still waits sees our card only while it is listed.
 * Our own channel always hears `profile` (id-less).
 */
async function afterSwitchWrite(organizationId: string, partners: boolean): Promise<void> {
    await afterBrandingWrite(organizationId, { partners });
    if (!partners) await broadcastToOrg(organizationId, 'alliance_update', { kind: 'profile' });
}

/**
 * The step down (`isFaceTakeDown`: `isListed: false`, the Listed switch off): the listing off on our row, the approaches off
 * too when sent false, the public page's listing stepped down with it when the card was listed. No face field is written and
 * no first row made, so the plan lock can let it through. No row yet: nothing is listed, nothing is written. A narrowing, so
 * it is open before the move too.
 */
async function takeOurFaceDown(input: Record<string, unknown>, organizationId: string): Promise<OurFaceSaved> {
    const current = await readFaceRow(organizationId);
    if (!current) return { firstSave: false, listed: false, steppedDownPublic: false };
    const wasListed = current.is_listed === true;
    const steppedDownPublic = wasListed ? await stepPublicDown(organizationId) : false;
    const patch: Record<string, unknown> = { is_listed: false, updated_at: new Date().toISOString() };
    if (input.acceptsDiplomaticMessages === false) patch.accepts_diplomatic_messages = false;
    const { error } = await supabase.from('org_directory_profiles').update(patch).eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to update directory profile' });
    await afterSwitchWrite(organizationId, wasListed);
    return { firstSave: false, listed: false, steppedDownPublic };
}

/**
 * Our face's save (`alliance:update_profile`, alliance:manage): the two switches alone, `isListed` and
 * `acceptsDiplomaticMessages`, each moving only when given as a boolean. A payload naming a face field (FACE_KEYS) is refused
 * 400 in words before anything is written; every other key is ignored. Unlisting is the step down (takeOurFaceDown). Any other
 * switch first needs the move (assertBrandingMoved: an org with a profile row the move has not recorded is refused in words);
 * an org with no row gets its record and its copy (unlisted) first, then the switch. Never writes a face column.
 */
export async function saveOurFace(input: unknown, organizationId: string): Promise<OurFaceSaved> {
    requireOrg('saveOurFace', organizationId);
    const bag = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
    if (FACE_KEYS.some((k) => Object.hasOwn(bag, k))) throw new BadRequest(FACE_KEYS_WORDS);
    if (isFaceTakeDown(bag)) return takeOurFaceDown(bag, organizationId);
    const isListed = typeof bag.isListed === 'boolean' ? bag.isListed : undefined;
    const accepts = typeof bag.acceptsDiplomaticMessages === 'boolean' ? bag.acceptsDiplomaticMessages : undefined;

    await assertBrandingMoved(organizationId);
    let current = await readFaceRow(organizationId);
    let firstSave = false;
    if (!current) {
        await syncDirectoryCopy(organizationId);
        firstSave = true;
        current = await readFaceRow(organizationId);
        if (!current) throw new Error('Failed to update directory profile');
    }
    const wasListed = current.is_listed === true;
    const patch: Record<string, unknown> = {};
    if (isListed !== undefined && isListed !== wasListed) patch.is_listed = isListed;
    if (accepts !== undefined && accepts !== (current.accepts_diplomatic_messages === true)) patch.accepts_diplomatic_messages = accepts;
    if (Object.keys(patch).length > 0) {
        patch.updated_at = new Date().toISOString();
        const { error } = await supabase.from('org_directory_profiles').update(patch).eq('organization_id', organizationId);
        handleSupabaseError({ error, message: 'Failed to update directory profile' });
    }
    const listed = isListed ?? wasListed;
    await afterSwitchWrite(organizationId, firstSave || listed !== wasListed);
    return { firstSave, listed, steppedDownPublic: false };
}

// ── The reads ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `alliance_profile` (alliance:view; Client-refused by role id and behind the Alliances switch in api/query.ts); our face from the one profile,
 * Branding's copy (none yet. Ours only; strict.
 */
export async function readOurFace(organizationId: string): Promise<OurFace> {
    requireOrg('readOurFace', organizationId);
    const orgRead = async () => {
        const { data, error } = await supabase.from('organizations').select('id, slug, member_count')
            .eq('id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the org' });
        if (!data) throw new Error('Failed to read the org');
        return data as { id: string; slug: string | null; member_count: number | null };
    };
    const [row, org, page, counts] = await Promise.all([
        readFaceRow(organizationId), orgRead(), readPageSwitches(organizationId), faceCountsOf(organizationId),
    ]);
    const face: OurFaceFields = row
        ? {
            displayName: row.display_name,
            description: row.description,
            logoUrl: row.logo_url,
            bannerUrl: row.banner_url,
            focusAreas: Array.isArray(row.focus_areas) ? row.focus_areas : [],
            recruitment: recruitmentOf(row.recruitment_status),
            rsiOrgUrl: row.rsi_org_url,
            discordInviteUrl: row.discord_invite_url,
            acceptsApproaches: row.accepts_diplomatic_messages === true,
        }
        : {
            // No copy yet (an org the move or its first Branding save has not reached): the name other orgs are shown by.
            displayName: ((await orgShownNamesOf([organizationId])).get(organizationId) ?? '').trim().slice(0, FACE_NAME_MAX),
            description: null, logoUrl: null, bannerUrl: null, focusAreas: [], recruitment: null,
            rsiOrgUrl: null, discordInviteUrl: null, acceptsApproaches: false,
        };
    const facts = { listed: row?.is_listed === true, pagePublished: page.published, pageListed: page.listed };
    const memberCount = typeof org.member_count === 'number' && Number.isSafeInteger(org.member_count) ? org.member_count : null;
    return {
        saved: row !== null,
        face,
        memberCount,
        ladder: { ...facts, rung: rungOf(facts), publicBlock: publicBlockOf(facts) },
        counts,
        consequences: faceConsequences({ ...facts, acceptsApproaches: face.acceptsApproaches }, counts, PUBLIC_WORDS),
        typedCountLine: typedCountLine(row?.member_count_display ?? null, memberCount),
        slug: org.slug ?? '',
    };
}
