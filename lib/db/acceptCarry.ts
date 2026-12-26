// What the accept of a joining member carries onto their onboarding (probation starts at the accept, and the sponsor named on
// the application is carried): the org's probation length, and the rule for the named sponsor. ONE source for the writer
// (lib/db/hrRecruitment.ts acceptApplication), the onboarding writers' own length (lib/db/hrOnboarding.ts: Start and Extend)
// and the Decide box's read (lib/db/peopleOpsReads/case.ts), so what the box says is what the accept does. Strict: a failed
// read throws.

import { supabase } from './common.js';
import { readMemberStanding } from './caseAccess.js';
import { PROBATION_DAYS } from '../peopleOps.js';
import type { SponsorNotCarried } from '../hireFollowUps.js';

/** The org's probation length; an org with no hr_settings row reads the column default. Strict. */
export async function probationDaysOf(organizationId: string): Promise<number> {
    if (!organizationId) throw new Error('probationDaysOf: organizationId is required');
    const { data, error } = await supabase.from('hr_settings').select('probation_days').eq('organization_id', organizationId).maybeSingle();
    if (error) throw new Error(`probationDaysOf: ${error.code ?? 'settings read failed'}`);
    const d = (data as { probation_days?: number } | null)?.probation_days;
    return Number.isInteger(d) && (d as number) >= PROBATION_DAYS.min && (d as number) <= PROBATION_DAYS.max ? d as number : PROBATION_DAYS.fallback;
}

export interface SponsorCarry {
    sponsorUserId: number;
    carried: boolean;
    notCarried: SponsorNotCarried | null;
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * The sponsor an application names, and whether the accept carries them onto the new track. Null when none is named. The
 * eligibility is hr:assign_sponsor's (lib/db/hrOnboarding.ts): a live member of the org, never a Client (by the system
 * Client ROLE ID; an unplaced Client role refuses), someone who left or was removed, or the member themselves. The
 * sponsorship's own state decides first: a required sponsorship the sponsor DECLINED is never carried, and one still ASKED
 * (they have not agreed) is not carried either; a referral, a recommendation and an accepted ask are. `memberId` null (no
 * account, so no track): not carried, `no_track`. Strict.
 */
export async function sponsorCarryOf(
    organizationId: string,
    named: { sponsorUserId: unknown; sponsorship: unknown },
    memberId: number | null,
): Promise<SponsorCarry | null> {
    if (!organizationId) throw new Error('sponsorCarryOf: organizationId is required');
    const sponsorUserId = named.sponsorUserId;
    if (!isId(sponsorUserId)) return null;
    const not = (why: SponsorNotCarried): SponsorCarry => ({ sponsorUserId, carried: false, notCarried: why });
    if (named.sponsorship === 'declined') return not('declined');
    if (named.sponsorship === 'asked') return not('not_agreed');
    if (memberId !== null && sponsorUserId === memberId) return not('self');
    const standing = await readMemberStanding(organizationId, sponsorUserId);
    if (standing.isClient || standing.departed) return not('not_member');
    if (memberId === null) return not('no_track');
    return { sponsorUserId, carried: true, notCarried: null };
}
