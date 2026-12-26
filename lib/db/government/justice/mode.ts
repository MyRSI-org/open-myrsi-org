// The Justice mode. The mode lives on the org's government row (government_configs.justice_mode beside
// justice_hears_removal), never the governmentsConfig blob. A missing row reads as Off. The reader is STRICT: a read that
// fails, or a row without a mode word, is a 503 in words, never a guess.
//
// gov:set_justice_mode (gov:admin): refused in words while no government is saved. A move to a hearing mode with no live
// judging office first creates one: a Judicial branch when the org has none, then ONE Appointed office, "Tribunal
// member" with 3 seats or "Judge" with 1, through the existing branch and office writers so 022's triggers apply. A move
// to Off closes nothing.

import { supabase, handleSupabaseError } from '../../common.js';
import {
    justiceModeOf, JUDGING_OFFICE_BY_MODE, JUDICIAL_BRANCH_NAME, type HearingMode, type JusticeMode,
} from '../../../justice.js';
import { GovernmentBranchType, PositionFillMethod } from '../../../../types.js';
import type { DelegationActor } from '../../officeDelegation.js';
import { createGovernmentBranch, createGovernmentPosition } from '../structure.js';
import { broadcastGovernmentUpdate } from '../internal.js';
import { liveJudgingOfficeIds } from './bench.js';
import { justiceDenial, justiceUnread } from './denial.js';

export interface JusticeSetting {
    /** A government_configs row exists (a government has been saved). */
    saved: boolean;
    mode: JusticeMode;
    hearsRemoval: boolean;
}

/** The org's mode and removal setting, read strictly (a missing row is Off; a failed read a 503 in words). */
export async function readJusticeSetting(organizationId: string): Promise<JusticeSetting> {
    if (!organizationId) throw new Error('readJusticeSetting: organizationId is required');
    const { data, error } = await supabase.from('government_configs')
        .select('id, justice_mode, justice_hears_removal')
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw justiceUnread('mode', { organizationId });
    if (!data) return { saved: false, mode: justiceModeOf(null), hearsRemoval: false };
    const row = data as { justice_mode?: unknown; justice_hears_removal?: unknown };
    let mode: JusticeMode;
    try {
        mode = justiceModeOf(row);
    } catch {
        throw justiceUnread('mode', { organizationId });
    }
    return { saved: true, mode, hearsRemoval: row.justice_hears_removal === true };
}

/** The mode alone, strictly. */
export async function readJusticeMode(organizationId: string): Promise<JusticeMode> {
    return (await readJusticeSetting(organizationId)).mode;
}

export interface SetJusticeModeResult {
    mode: JusticeMode;
    hearsRemoval: boolean;
    /** The judging office this move created, or null (one already judged, or the move was to Off). */
    createdOffice: { id: number; name: string; seats: number; branchId: number } | null;
}

/** The live branch the judging office goes in: a Judicial one, else one already named for the judiciary, else a new one. */
async function judicialBranchId(organizationId: string): Promise<number> {
    const { data, error } = await supabase.from('government_branches')
        .select('id, branch_type, name')
        .eq('organization_id', organizationId)
        .is('archived_at', null)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .limit(200);
    handleSupabaseError({ error, message: "Couldn't read the government's branches." });
    const rows = (data ?? []) as Array<{ id: number; branch_type: string | null; name: string | null }>;
    // Branch names are unique among live rows (022): a branch already called "Judiciary" is used, never duplicated.
    const found = rows.find((b) => b.branch_type === GovernmentBranchType.Judicial) ?? rows.find((b) => b.name === JUDICIAL_BRANCH_NAME);
    if (found) return found.id;
    const branch = await createGovernmentBranch({ name: JUDICIAL_BRANCH_NAME, branchType: GovernmentBranchType.Judicial }, organizationId);
    if (!branch) throw new Error('setJusticeMode: the Judicial branch was not created');
    return branch.id;
}

async function createJudgingOffice(organizationId: string, actor: DelegationActor | undefined, mode: HearingMode): Promise<NonNullable<SetJusticeModeResult['createdOffice']>> {
    const spec = JUDGING_OFFICE_BY_MODE[mode];
    // Office names are unique among live rows (022): one already called this that cannot judge is said in words.
    const { data: named, error } = await supabase.from('government_positions')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('name', spec.name)
        .is('archived_at', null)
        .limit(1);
    handleSupabaseError({ error, message: "Couldn't read the government's offices." });
    if ((named ?? []).length > 0) throw justiceDenial('OFFICE_NAME_TAKEN', { organizationId, mode });
    const branchId = await judicialBranchId(organizationId);
    const office = await createGovernmentPosition({
        branchId,
        name: spec.name,
        fillMethod: PositionFillMethod.Appointed,
        maxHolders: spec.seats,
        canJudge: true,
        permissionsGranted: [],
    }, organizationId, actor);
    if (!office) throw new Error('setJusticeMode: the judging office was not created');
    return { id: office.id, name: spec.name, seats: spec.seats, branchId };
}

/**
 * gov:set_justice_mode (gov:admin; the dispatcher's map). `hearsRemoval` is written only when sent. The office is
 * created before the mode moves, so a mode never reads on with no office that can judge; a second move finds the office
 * and creates nothing.
 */
export async function setJusticeMode(
    organizationId: string,
    actor: DelegationActor | undefined,
    input: { mode: JusticeMode; hearsRemoval?: boolean },
): Promise<SetJusticeModeResult> {
    if (!organizationId) throw new Error('setJusticeMode: organizationId is required');
    const fields = { organizationId, actorUserId: actor?.id ?? null, mode: input.mode };
    const setting = await readJusticeSetting(organizationId);
    if (!setting.saved) throw justiceDenial('NO_GOVERNMENT', fields);

    let createdOffice: SetJusticeModeResult['createdOffice'] = null;
    // A failed read of the judging offices refuses in words (503), never a bare 500 and never a second office.
    if (input.mode !== 'off') {
        const offices = await liveJudgingOfficeIds(organizationId).catch(() => { throw justiceUnread('bench', fields); });
        if (offices.length === 0) createdOffice = await createJudgingOffice(organizationId, actor, input.mode);
    }

    const patch: Record<string, unknown> = { justice_mode: input.mode, updated_at: new Date().toISOString() };
    if (input.hearsRemoval !== undefined) patch.justice_hears_removal = input.hearsRemoval;
    const { data, error } = await supabase.from('government_configs')
        .update(patch)
        .eq('organization_id', organizationId)
        .select('justice_mode, justice_hears_removal');
    handleSupabaseError({ error, message: "Couldn't save the Justice setting." });
    const row = ((data ?? []) as Array<{ justice_mode: string; justice_hears_removal: boolean }>)[0];
    if (!row) throw justiceDenial('NO_GOVERNMENT', fields);
    broadcastGovernmentUpdate(organizationId, 'structure');
    return { mode: input.mode, hearsRemoval: row.justice_hears_removal === true, createdOffice };
}
