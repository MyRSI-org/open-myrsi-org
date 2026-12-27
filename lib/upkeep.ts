// Closing the site for a while, signing everyone out, and the check of the treasury's balances: 15.8 left the first two to its operator
// settings, and on the hosted service all three are its operator's. Here they are the Admin role's.
import { BadRequest } from '../api/actions/badRequest.js';
import { mustBeAdmin } from './adminRole.js';
import { securityAudit } from './audit.js';
import { dailyJobsFiringBetween } from './cronJobs.js';
import { signalEverySessionEnded } from './db/commsCutSignal.js';
import { listTreasuryDrift, readPlatformSettingsUncached, recomputeTreasuryBalance, writeForceLogout, writePlatformSettingsTogether, type PlatformSettings } from './db/platform.js';
import { refusedDenial } from './errors.js';
import { THE_ORG_ID } from './installation.js';
import { closeHeldStreams, endStreamsSignedBefore } from './live/recheck.js';
import { importHoldsTheSite } from './orgImport/going.js';
import { cleanBareClose, MAINTENANCE_HELD_JOBS_KEY, maintenancePhase } from './maintenanceWindow.js';
import { log as baseLog } from './log.js';

const log = baseLog.child({ module: 'upkeep' });

export interface ClosedState { closed: boolean; message: string; since: string | null }

const stateOf = (s: PlatformSettings): ClosedState => ({
    closed: maintenancePhase(s, Date.now()) === 'closed',
    message: typeof s.maintenance_message === 'string' ? s.maintenance_message : '',
    since: typeof s.maintenance_started_at === 'string' ? s.maintenance_started_at : null,
});

/** Read from the database itself: an answer from before a failed read must not be written over what is there. */
async function settingsNow(): Promise<PlatformSettings> {
    const { settings, origin } = await readPlatformSettingsUncached();
    if (origin !== 'fresh') {
        throw refusedDenial("Couldn't read the settings. Nothing was changed. Try again.", { auditEvent: 'upkeep.settings_unread', httpStatus: 503, clientCode: 'SETTINGS_UNREAD', fields: { organizationId: THE_ORG_ID } });
    }
    return settings;
}
/** An import closes the site and opens it again itself. */
function notDuringImport(userId: number): void {
    if (importHoldsTheSite()) throw refusedDenial('An import is running.', { auditEvent: 'upkeep.import_running', httpStatus: 409, clientCode: 'IMPORT_BUSY', fields: { organizationId: THE_ORG_ID, userId } });
}
const record = (event: string, action: string, userId: number): void => { securityAudit({ event, outcome: 'allowed', organizationId: THE_ORG_ID, actorUserId: userId, action }); };

export async function closedState(userId: number): Promise<ClosedState> {
    await mustBeAdmin(userId, 'upkeep.denied');
    return stateOf(await settingsNow());
}

/** Everyone but the Admin role is held until it is opened again, and no scheduled job starts. */
export async function closeSite(userId: number, message: unknown): Promise<ClosedState> {
    await mustBeAdmin(userId, 'upkeep.denied');
    const clean = cleanBareClose({ message, scope: 'platform_wide' });
    if (!clean.ok) throw new BadRequest(clean.errors[0]?.message ?? 'Change the message and try again.');
    notDuringImport(userId);
    await closeNow(clean.message);
    record('upkeep.closed', 'admin:close_site', userId);
    return stateOf(await settingsNow());
}
/** The close itself, for whoever has asked who is asking. */
export async function closeNow(message: string): Promise<void> {
    const now = stateOf(await settingsNow());
    await writePlatformSettingsTogether({
        maintenance_window: null, maintenance_mode: true, maintenance_message: message, maintenance_scope: 'platform_wide',
        maintenance_started_at: now.closed && now.since !== null ? now.since : new Date().toISOString(),
    });
    // Open tabs and voice of everyone held end too; neither may undo the close.
    await closeHeldStreams();
    if (!now.closed) signalEverySessionEnded();
}

/** How far back a close with no known start looks for daily jobs that did not run. */
const LOOK_BACK_MS = 7 * 86_400_000;
export async function openSite(userId: number): Promise<ClosedState> {
    await mustBeAdmin(userId, 'upkeep.denied');
    notDuringImport(userId);
    if (await openNowAgain()) record('upkeep.opened', 'admin:open_site', userId);
    return stateOf(await settingsNow());
}
/** The opening itself; false where the site was open. */
export async function openNowAgain(): Promise<boolean> {
    const settings = await settingsNow();
    const now = stateOf(settings);
    if (!now.closed) return false;
    const since = now.since === null ? Number.NaN : Date.parse(now.since);
    const waiting = settings[MAINTENANCE_HELD_JOBS_KEY];
    const jobs = dailyJobsFiringBetween(Number.isFinite(since) ? since : Date.now() - LOOK_BACK_MS, Date.now() + 30_000);
    await writePlatformSettingsTogether({
        maintenance_window: null, maintenance_mode: false, maintenance_started_at: null,
        [MAINTENANCE_HELD_JOBS_KEY]: [...new Set([...(Array.isArray(waiting) ? waiting.filter((n): n is string => typeof n === 'string') : []), ...jobs])],
    });
    return true;
}

/** Every session signed before now is refused at its next request, whoever pressed it included. */
export async function signEveryoneOut(userId: number): Promise<{ signedOutBefore: string }> {
    await mustBeAdmin(userId, 'upkeep.denied');
    const at = new Date().toISOString();
    try {
        await writeForceLogout(at, null);
    } catch (e) {
        log.error('nobody was signed out: the time was not saved', { err: e });
        throw refusedDenial('Nobody was signed out. Try again.', { auditEvent: 'upkeep.sign_out_failed', httpStatus: 503, clientCode: 'SIGN_OUT_FAILED', fields: { organizationId: THE_ORG_ID, userId } });
    }
    record('upkeep.everyone_signed_out', 'admin:sign_everyone_out', userId);
    endStreamsSignedBefore(at);
    signalEverySessionEnded(at);
    return { signedOutBefore: at };
}

export interface DriftedAccount { accountId: number; name: string; stored: number; booked: number; seenAt: string }
/** Accounts whose stored balance is not the sum of their ledger, as the nightly check found them. */
export async function driftedAccounts(userId: number): Promise<{ accounts: DriftedAccount[]; total: number }> {
    await mustBeAdmin(userId, 'upkeep.denied');
    const { rows, total } = await listTreasuryDrift();
    return { total, accounts: rows.filter((r) => r.organizationId === THE_ORG_ID).map((r) => ({ accountId: r.accountId, name: r.accountName, stored: r.cached, booked: r.computed, seenAt: r.seenAt })) };
}

/** Sets a stored balance to the sum of its ledger. The ledger itself is never written. */
export async function repairBalance(userId: number, accountId: unknown, stored: unknown, booked: unknown): Promise<{ outcome: 'recomputed' | 'agrees' }> {
    await mustBeAdmin(userId, 'upkeep.denied');
    let done: { outcome: 'recomputed' | 'agrees' };
    try {
        done = await recomputeTreasuryBalance(THE_ORG_ID, accountId, stored, booked);
    } catch (e) {
        throw refusedDenial(e instanceof Error ? e.message : 'Balance not changed. Try again.', { auditEvent: 'upkeep.balance_refused', httpStatus: 409, clientCode: 'BALANCE_REFUSED', fields: { organizationId: THE_ORG_ID, userId } });
    }
    securityAudit({ event: 'upkeep.balance_repaired', outcome: done.outcome, organizationId: THE_ORG_ID, actorUserId: userId, action: 'admin:repair_balance', accountId: Number(accountId) });
    return done;
}
