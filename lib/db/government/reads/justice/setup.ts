// `gov_justice_setup` (gov:admin), what the mode setting is decided against: the mode and the removal setting (strict: a
// failed read is the subset's 503/500, never "Off"), the live judging offices with their seats, the judges who can sit
// today (judgePool: exact, or unavailable) and the cases being heard that this viewer may read.
import { supabase } from '../../../common.js';
import { liveSeatHoldersOf } from '../../internal.js';
import type { GovJusticeSetup } from '../../../../justiceReads.js';
import { readJusticeSetting } from '../../justice/mode.js';
import { judgePool } from '../../justice/bench.js';
import { countReadableHearings } from './lists.js';
import { block, GovReadError, rowsOf, toOfficeRef, type GovViewer } from '../common.js';

/** An org's judging offices are a handful; a page at this is refused rather than trusted. */
const OFFICE_CAP = 100;

export async function readJusticeSetup(organizationId: string, viewer: GovViewer, now: Date = new Date()): Promise<GovJusticeSetup> {
    if (!organizationId) throw new Error('readJusticeSetup: organizationId is required');
    const setting = await readJusticeSetting(organizationId);
    const nowIso = now.toISOString();
    const [offices, judges, openCases] = await Promise.all([
        block('the judging offices', organizationId, async () => {
            const rows = rowsOf<{ id: number; name: string | null; max_holders: number; archived_at: string | null }>(await supabase.from('government_positions')
                .select('id, name, max_holders, archived_at')
                .eq('organization_id', organizationId).eq('can_judge', true).is('archived_at', null)
                .order('id', { ascending: true }).limit(OFFICE_CAP), 'the judging offices');
            if (rows.length >= OFFICE_CAP) throw new GovReadError('the judging offices (too many rows)');
            const held = await Promise.all(rows.map((o) => liveSeatHoldersOf(organizationId, [o.id], nowIso)));
            return rows.map((o, i) => ({ ...(toOfficeRef(o) as NonNullable<ReturnType<typeof toOfficeRef>>), seats: o.max_holders, holders: held[i].length }));
        }),
        block('the judges who can sit', organizationId, async () => (await judgePool(organizationId, now)).pool.length),
        block('the cases being heard', organizationId, () => countReadableHearings(organizationId, viewer)),
    ]);
    return { mode: setting.mode, hearsRemoval: setting.hearsRemoval, saved: setting.saved, offices, judges, openCases };
}
