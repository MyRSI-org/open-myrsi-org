// The orgs an operation's page names, for a picture's filing (lib/db/support/frameRelation.ts). The operation as the detail
// hydrates it for every reader (lib/db/ops.ts getFullOperationDetails, before any reader's projection), and the orgs its people,
// its allied list and its logistics name. Its own module so a test can stand in for the detail's many reads.
import { getFullOperationDetails } from '../ops.js';
import { orgsNamedTo } from '../opGuests.js';
import { isOperationStub } from '../../operations/projection.js';

/**
 * The orgs (lowercased, never `viewerOrg`) the operation `operationId` of `hostOrgId` names to a reader in `viewerOrg`. Throws
 * when it cannot be told: the operation gone, or a part naming people (seats, deputies, the debrief) that could not be read.
 */
export async function operationOrgsNamed(viewerOrg: string, hostOrgId: string, operationId: string): Promise<Set<string>> {
    if (!viewerOrg || !hostOrgId) throw new Error('operationOrgsNamed: organizationId is required');
    const op = await getFullOperationDetails(operationId, hostOrgId);
    if (!op || isOperationStub(op)) throw new Error('the operation read (gone)');
    if (op.seatsUnavailable || op.runDeputiesUnavailable || op.aarEntriesUnavailable) throw new Error('the operation read (a part unread)');
    return orgsNamedTo(viewerOrg, op);
}
