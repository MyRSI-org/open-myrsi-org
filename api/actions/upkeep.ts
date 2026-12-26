// What an owner of one server does for it now and then. The Admin role is asked for again inside each.
import { serverHealth } from '../../lib/serverHealth.js';
import { closedState, closeSite, driftedAccounts, openSite, repairBalance, signEveryoneOut } from '../../lib/upkeep.js';

interface Payload { userId: number; message?: unknown; accountId?: unknown; stored?: unknown; booked?: unknown }
export const upkeepActions = {
    'admin:server_health': ({ userId }: Payload) => serverHealth(userId),
    'admin:site_state': ({ userId }: Payload) => closedState(userId),
    'admin:close_site': ({ userId, message }: Payload) => closeSite(userId, message),
    'admin:open_site': ({ userId }: Payload) => openSite(userId),
    'admin:sign_everyone_out': ({ userId }: Payload) => signEveryoneOut(userId),
    'admin:drifted_accounts': ({ userId }: Payload) => driftedAccounts(userId),
    'admin:repair_balance': ({ userId, accountId, stored, booked }: Payload) => repairBalance(userId, accountId, stored, booked),
};
export const UPKEEP_ACTION_NAMES: readonly string[] = Object.freeze(Object.keys(upkeepActions));
