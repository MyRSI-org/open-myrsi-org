import { describe, it, expect } from 'vitest';
import {
    deleteOperationPhase, deleteScheduleEntry, deleteOperationTask, deleteCommandNode,
    deleteBoardElement, deleteLogisticsItem,
} from '../lib/db/ops';
import { deleteContribution } from '../lib/db/opDebrief';
import { deleteUnitPost } from '../lib/db/system';

// Regression: indirect (parent-scoped) deletes must fail closed when their scoping
// key is missing. The operation-child tables carry no organization_id, so they are
// scoped by the (already org-verified) operation_id; unit_posts is scoped by its
// unit's org. The guard throws before any DB call, so a caller that forgets to
// thread the scope can't issue an unscoped (cross-tenant) delete under service-role.
describe('operation-child deletes require operationId (fail closed)', () => {
    const cases: Array<[string, () => Promise<unknown>]> = [
        ['deleteOperationPhase', () => deleteOperationPhase(1)],
        ['deleteScheduleEntry', () => deleteScheduleEntry(1)],
        ['deleteOperationTask', () => deleteOperationTask(1)],
        ['deleteCommandNode', () => deleteCommandNode(1)],
        ['deleteBoardElement', () => deleteBoardElement(1)],
        ['deleteLogisticsItem', () => deleteLogisticsItem(1)],
        // The debrief contribution delete (replaced deleteAAREntry).
        ['deleteContribution', () => deleteContribution('org-1', undefined as unknown as string, 1, 1, true)],
    ];

    for (const [name, fn] of cases) {
        it(`${name} rejects without operationId`, async () => {
            await expect(fn()).rejects.toThrow(/operationId is required/);
        });
    }
});

describe('deleteUnitPost requires organizationId (fail closed)', () => {
    it('rejects without organizationId', async () => {
        await expect(deleteUnitPost('post_1')).rejects.toThrow(/organizationId is required/);
    });
});
