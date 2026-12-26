// A site that was closed and then lost its last admin: only someone on the Admin role can open it, so the way to become one stays open
// through a close, for whoever has the setup code. Everybody else is held as before.
import { adminExists } from './firstBoot.js';
import { MAINTENANCE_READ_BOUND_MS } from './maintenanceAdmin.js';
import { withinMs } from './maintenanceWindow.js';
import { log as baseLog } from './log.js';

const log = baseLog.child({ module: 'noAdmin' });

/** Whether nobody is on the Admin role. A read that fails or takes too long is no proof of that, and the site stays closed. */
export async function nobodyIsAdmin(): Promise<boolean> {
    try {
        return !(await withinMs(adminExists(), MAINTENANCE_READ_BOUND_MS));
    } catch (e) {
        log.warn('whether there is an admin could not be read: the site stays closed', { code: (e as { code?: unknown } | null)?.code ?? null });
        return false;
    }
}

/** What the claim page sends. Each asks for the setup code, or for the proof it was given, itself. */
const CLAIM_ACTIONS: ReadonlySet<unknown> = new Set(['auth:claim_org', 'auth:check_rsi', 'auth:finalize_setup', 'org:claim']);
export const claimsWithNoAdmin = async (action: unknown): Promise<boolean> => CLAIM_ACTIONS.has(action) && await nobodyIsAdmin();
