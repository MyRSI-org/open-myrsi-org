import { describe, it, expect } from 'vitest';
import {
    deleteCertification, deleteCommendation, deleteSpecializationTag, deleteServiceType,
    deleteLimitingMarker, deleteExternalTool, deleteLocation, deleteRadioChannel,
    deleteTrustedFeed, deleteRole, deleteUnit, deleteRank, deleteAnnouncement,
} from '../lib/db/system';

// Regression: every admin "delete by id" helper must require an organizationId and fail closed if it's missing
// — the throw happens before any DB call, so a caller that forgets to scope can't issue an unscoped
// (cross-tenant) delete under the service-role key. (Mirrors the old deleteConductEntry, the model)
describe('delete helpers require organizationId (fail closed)', () => {
    const cases: Array<[string, () => Promise<unknown>]> = [
        ['deleteCertification', () => deleteCertification(1)],
        ['deleteCommendation', () => deleteCommendation(1)],
        ['deleteSpecializationTag', () => deleteSpecializationTag(1)],
        ['deleteServiceType', () => deleteServiceType(1)],
        ['deleteLimitingMarker', () => deleteLimitingMarker(1)],
        ['deleteExternalTool', () => deleteExternalTool(1)],
        ['deleteLocation', () => deleteLocation(1)],
        ['deleteRadioChannel', () => deleteRadioChannel('x')],
        ['deleteTrustedFeed', () => deleteTrustedFeed('x')],
        ['deleteRole', () => deleteRole(1)],
        ['deleteUnit', () => deleteUnit(1)],
        ['deleteRank', () => deleteRank(1)],
        ['deleteAnnouncement', () => deleteAnnouncement('x')],
    ];

    for (const [name, fn] of cases) {
        it(`${name} rejects without organizationId`, async () => {
            await expect(fn()).rejects.toThrow(/organizationId is required/);
        });
    }
});
