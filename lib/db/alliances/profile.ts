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

import { supabase, handleSupabaseError, isModuleOn } from '../common.js';
import { RenderableDenial } from '../../errors.js';
import { ALLIANCE_WORDS } from '../../alliances.js';
import { type PublicBlock } from '../../allianceFace.js';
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

// ── The fields ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Trim and cut; empty is null. */
export function clampText(value: unknown, max: number): string | null {
    if (typeof value !== 'string') return null;
    return value.trim().slice(0, max) || null;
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
