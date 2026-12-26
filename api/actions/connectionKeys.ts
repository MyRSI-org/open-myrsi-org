// The keys of Discord, voice, the assistant and UEX. The Admin role is asked for again inside: the permission alone does not open it.
import { clearConnectionKeys, connectionKeys, saveConnectionKeys, testConnection } from '../../lib/connectionKeys.js';

interface Payload { userId: number; service?: unknown; values?: unknown }
export const connectionKeyActions = {
    'admin:connection_keys': ({ userId }: Payload) => connectionKeys(userId),
    'admin:save_connection_keys': ({ userId, service, values }: Payload) => saveConnectionKeys(userId, service, values),
    'admin:clear_connection_keys': ({ userId, service }: Payload) => clearConnectionKeys(userId, service),
    'admin:test_connection_keys': ({ userId, service }: Payload) => testConnection(userId, service),
};
export const CONNECTION_KEY_ACTION_NAMES: readonly string[] = Object.freeze(Object.keys(connectionKeyActions));
