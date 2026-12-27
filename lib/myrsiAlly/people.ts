// Who of ours an org on myrsi.org is told of on an operation: whoever answered on one of theirs, or leads or is on the roster of one of ours,
// and may still read it here.
import { chunksOf } from '../db/exactReads.js';
import { grantingPolicyMemo } from '../db/officeGrants.js';
import { MEMBER_JUDGE_SELECT, strictOperationReader } from '../db/opRosterDrop.js';
import { maySee, type LinkViewer } from '../link/guest.js';
import { shownPeople, type Shown } from '../link/people.js';
import type { LinkOpPlan } from '../link/types.js';
import { memberWouldSee, type OperationProjectionSource, type OperationReader } from '../operations/projection.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { ORG, handleSupabaseError, log, supabase } from './store.js';

/** A plan of a partner names its markers by their codes, one of ours by their ids. */
const readerSelect = (): string => MEMBER_JUDGE_SELECT.replace('security_limiting_markers(id)', 'security_limiting_markers(id, code)');

interface Judged { may: Map<number, { name: Shown; reader: OperationReader }>; unsure: Set<number> }
/** Those of these members who may be named at all and may open operations, each as they read them now. `unsure`: they could not be judged, and are left out until they can be. */
async function judged(ids: readonly number[]): Promise<Judged> {
    const names = await shownPeople(ids);
    const memo = grantingPolicyMemo();
    const out: Judged = { may: new Map(), unsure: new Set() };
    for (const some of chunksOf([...names.keys()])) {
        const { data, error } = await supabase.from('users').select(readerSelect()).eq('organization_id', ORG).in('id', some).is('deleted_at', null).limit(some.length);
        handleSupabaseError({ error, message: 'The members could not be read' });
        for (const raw of (data ?? []) as unknown as Array<Record<string, unknown>>) {
            const id = Number(raw.id);
            const name = names.get(id);
            try {
                const reader = await strictOperationReader(raw, memo);
                if (name && permissionSatisfied(reader.permissions as string[] | undefined, 'operations:view')) out.may.set(id, { name, reader });
            } catch (err) {
                out.unsure.add(id);
                log.warn('a member could not be judged and is not named to an ally', { userId: id, kind: err instanceof Error ? err.name : typeof err });
            }
        }
    }
    return out;
}
const named = (all: Judged, may: (reader: OperationReader) => boolean): Map<number, Shown> => new Map([...all.may].filter(([, m]) => may(m.reader)).map(([id, m]) => [id, m.name]));

/** Those of these members who may read this operation of theirs now, as they are named to a partner. */
export const readersOf = async (plan: Pick<LinkOpPlan, 'clearanceLevel' | 'markers'>, ids: readonly number[]): Promise<Map<number, Shown>> =>
    named(await judged(ids), (reader) => maySee(plan, reader as unknown as LinkViewer));
/** The same for one of ours, by the rule that puts a member on its roster. Throws when one cannot be judged: a plan is said once, and would be without them until its next change. */
export async function readersOfOurs(op: OperationProjectionSource, ids: readonly number[]): Promise<Map<number, Shown>> {
    const all = await judged(ids);
    if (all.unsure.size > 0) throw new Error('Not every member could be judged');
    return named(all, (reader) => memberWouldSee(op, reader, 'roster'));
}

/** Of these members, by operation of ours, those who may not be named on it any more. One who cannot be judged is not among them: the next pass asks again. */
export async function lostOn(who: ReadonlyMap<string, ReadonlySet<number>>): Promise<Map<string, number[]>> {
    const out = new Map<string, number[]>();
    const all = await judged([...new Set([...who.values()].flatMap((ids) => [...ids]))]);
    for (const some of chunksOf([...who.keys()])) {
        const { data, error } = await supabase.from('operations').select('id, status, type, owner_id, is_special, clearance_level, limiting_markers:operation_limiting_markers(marker_id)').eq('organization_id', ORG).in('id', some).limit(some.length);
        handleSupabaseError({ error, message: 'The operations could not be read' });
        for (const o of data ?? []) {
            const op = {
                id: o.id, status: o.status, type: o.type as OperationProjectionSource['type'], organizationId: ORG, ownerId: o.owner_id ?? undefined, isSpecial: o.is_special, clearanceLevel: o.clearance_level,
                limitingMarkers: (o.limiting_markers ?? []).map((m) => ({ id: m.marker_id })),
            };
            const reads = named(all, (reader) => memberWouldSee(op, reader, 'roster'));
            const lost = [...who.get(o.id) ?? []].filter((id) => !reads.has(id) && !all.unsure.has(id));
            if (lost.length > 0) out.set(o.id, lost);
        }
    }
    return out;
}
