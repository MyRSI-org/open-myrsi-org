import { PROBATION_VISIBLE_PERMS, holdsAnyOf } from '../../../../lib/personnelVisibility';

/**
 * Whether the member record's Awards tab asks `academy_transcript` at all (pure). The reader decides who reads a
 * training record; this only spares a request whose answer can be nothing but its ONE 404.
 */
export interface TrainingRecordAsker {
    selfId: number | null;
    /** The viewer's RESOLVED permissions (the reader's literal service-file check reads them). */
    permissions: readonly string[] | null | undefined;
    has: (permission: string) => boolean;
    isClient: boolean;
    academyOn: boolean;
}

/**
 * The Academy on, never a Client, and the viewer one of the reader's kinds: the member, academy:manage, academy:instruct,
 * or a service-file permission from the reader's own literal set (`PROBATION_VISIBLE_PERMS`, shared with the server). A
 * necessary condition only: the reader decides (an instructor is admitted only on a run the member is on), and this never
 * draws the link by itself.
 */
export function mayAskTrainingRecord(a: TrainingRecordAsker, memberId: number): boolean {
    if (!a.academyOn || a.isClient) return false;
    return a.selfId === memberId
        || a.has('academy:manage') || a.has('academy:instruct')
        || holdsAnyOf(a.permissions, PROBATION_VISIBLE_PERMS) || PROBATION_VISIBLE_PERMS.some((p) => a.has(p));
}
