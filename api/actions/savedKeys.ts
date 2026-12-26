// Changing the key that protects the saved keys. The Admin role is asked for again inside: the permission alone does not open it.
import { rewriteSavedKeys, savedKeysState } from '../../lib/savedKeys.js';

export const savedKeyActions = {
    'admin:saved_keys': ({ userId }: { userId: number }) => savedKeysState(userId),
    'admin:rewrite_saved_keys': ({ userId }: { userId: number }) => rewriteSavedKeys(userId),
};
export const SAVED_KEY_ACTION_NAMES: readonly string[] = Object.freeze(Object.keys(savedKeyActions));
