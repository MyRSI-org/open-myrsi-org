// What a clearance writer sets for an owed grant (no one is owed work they cannot act on). A vetting granted by a decider without
// admin:user:manage_clearance owes the clearance to that permission's holders (`clearance_grant`, lib/db/clearanceNotices.ts), but the granted
// level lives on the vetting case, which a holder who does no casework cannot read. `people_needs_you`'s owed band carries, on the viewer's own
// open `clearance_grant` rows and only while they hold admin:user:manage_clearance now, the member, the level owed (owedGrantLevelsOf: its id
// and name, never the vetting's reason, checks, notes or case), whether they already hold it as it reads, and whether the grant clamp would let
// THIS viewer set it (mayGrant: clearanceGrantCeiling, the clamp's own rule; the row offers Set or Close only then). The row's Set sends
// admin:write_owed_clearance (lib/db/users.ts writeOwedClearance), which re-reads all of it. Strict; explicit columns; ids only from the
// viewer's own rows.

import { supabase } from '../common.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { CLEARANCE_REVIEWED_LEVEL, mayHaveLapsed } from '../../clearanceLapse.js';
import { owedGrantLevelsOf } from '../vetting.js';
import { CLEARANCE_WRITE_PERMISSION, clearanceGrantOwed } from '../clearanceNotices.js';
import { clearanceGrantCeiling } from '../clearanceGrant.js';
import { clearanceGrantable } from '../../hireFollowUps.js';
import type { ClearanceGrantFacts } from '../../peopleOpsReads.js';
import type { RecordOwedClearance } from '../../../types.js';
import type { CaseActor } from '../caseAccess.js';
import { isId, requireOrg, rowsOf } from './common.js';

const MEMBER_SELECT = 'id, name, display_name, clearance_level_id, clearance_reviewed_at';

/**
 * The member holds this level as it reads now: their stored level, and no lapse possible (mayHaveLapsed, as the writer's own
 * levelIdAsRead asks first). A clearance that may have lapsed is not held here: Set then renews it, or answers that it holds.
 */
const holds = (m: { clearance_level_id: number | null; clearance_reviewed_at: string | null }, levelId: number, nowMs: number): boolean =>
    m.clearance_level_id === levelId && !mayHaveLapsed(CLEARANCE_REVIEWED_LEVEL, m.clearance_reviewed_at, nowMs);

/**
 * The members named by `sourceIds` (the viewer's own open `clearance_grant` rows: the member's id), by source id. The
 * permission is checked before any read. Then one round: the members, the levels owed them (owedGrantLevelsOf: the open
 * grants, the granted vettings, then the levels and their rungs, never the vetting's reason) and the viewer's ceiling,
 * together; the levels and the ceiling count only once a member is in the org.
 */
export async function readClearanceGrantFacts(organizationId: string, actor: CaseActor, sourceIds: readonly string[]): Promise<Map<string, ClearanceGrantFacts>> {
    requireOrg('readClearanceGrantFacts', organizationId);
    const out = new Map<string, ClearanceGrantFacts>();
    if (!permissionSatisfied(actor.permissions, CLEARANCE_WRITE_PERMISSION)) return out;
    const ids = [...new Set(sourceIds.filter((s) => /^[1-9]\d{0,15}$/.test(s)).map(Number).filter(isId))];
    if (ids.length === 0) return out;
    const levelsRead = owedGrantLevelsOf(organizationId, ids);
    const ceilingRead = clearanceGrantCeiling(organizationId, actor.userId);
    // Settled below only once a member is in the org; a failure then throws there.
    levelsRead.catch(() => undefined);
    ceilingRead.catch(() => undefined);
    const members = rowsOf<{ id: number; name: string | null; display_name: string | null; clearance_level_id: number | null; clearance_reviewed_at: string | null }>(await supabase.from('users')
        .select(MEMBER_SELECT)
        .eq('organization_id', organizationId)
        .in('id', ids)
        .order('id', { ascending: true })
        .limit(ids.length), 'the members owed a clearance');
    if (members.length === 0) return out;
    const [levelOf, ceiling] = await Promise.all([levelsRead, ceilingRead]);
    const nowMs = Date.now();
    for (const m of members) {
        const owed = levelOf.get(m.id) ?? null;
        const level = owed ? owed.level : null;
        // A rung is compared only against a ceiling that is a number (an Admin's 'any' needs none; null grants nothing).
        const rung = owed && typeof ceiling === 'number' && owed.rung !== null ? owed.rung : undefined;
        const name = (m.display_name ?? '').trim() || (m.name ?? '').trim() || 'A member';
        const mayGrant = level !== null && (ceiling === 'any' || (rung !== undefined && clearanceGrantable(rung, ceiling)));
        out.set(String(m.id), { member: { userId: m.id, name }, level, held: level !== null && holds(m, level.id, nowMs), mayGrant });
    }
    return out;
}

/**
 * The member record's owed grant (the `clearance_grant` row sends its writers to the record): for a clearance writer on
 * another member's record while a grant is owed, the level, whether it is held, and whether the clamp lets THIS viewer set it
 * (readClearanceGrantFacts' own answer, without the member). Null without the permission, on their own record, or when nothing
 * is owed (one read). Strict.
 */
export async function readRecordOwedClearance(organizationId: string, actor: CaseActor, memberId: number): Promise<RecordOwedClearance | null> {
    requireOrg('readRecordOwedClearance', organizationId);
    if (!isId(memberId) || actor.userId === memberId || !permissionSatisfied(actor.permissions, CLEARANCE_WRITE_PERMISSION)) return null;
    if (!(await clearanceGrantOwed(organizationId, memberId))) return null;
    const f = (await readClearanceGrantFacts(organizationId, actor, [String(memberId)])).get(String(memberId));
    return f ? { level: f.level, held: f.held, mayGrant: f.mayGrant } : null;
}
