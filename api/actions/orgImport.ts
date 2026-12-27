// The import of an org's file from myrsi.org. The Admin role is asked for again inside: the permission alone does not open it.
import { checkFile, closeImport, importState, runImport, startOver, takeParts } from '../../lib/orgImport/run.js';

interface Payload { userId: number; text?: unknown; wait?: unknown; parts?: unknown; after?: unknown; digest?: unknown; address?: unknown; ticks?: unknown; notMe?: unknown }
export const orgImportActions = {
    'admin:import_state': ({ userId, text, wait }: Payload) => importState(userId, { text, wait }),
    'admin:import_part': ({ userId, parts, after }: Payload) => takeParts(userId, { parts, after }),
    'admin:import_check': ({ userId }: Payload) => checkFile(userId),
    'admin:import_run': ({ userId, digest, address, ticks, notMe }: Payload) => runImport(userId, { digest, address, ticks, notMe }),
    'admin:import_start_over': ({ userId }: Payload) => startOver(userId),
    'admin:import_close': ({ userId }: Payload) => closeImport(userId),
};
export const ORG_IMPORT_ACTION_NAMES: readonly string[] = Object.freeze(Object.keys(orgImportActions));
