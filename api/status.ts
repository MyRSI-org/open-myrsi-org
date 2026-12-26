import type { Request, Response } from 'express';
import { getPlatformSettingsWithOrigin, lastKnownMaintenanceSettings } from '../lib/db.js';
import { lastKnownIncidentWords } from '../lib/db/tenantNotices.js';
import { maintenancePhase, maintenanceScopeOf, outageReference, publicWindow, withinMs, type MaintenanceFacts, type PlatformStatusAnswer } from '../lib/maintenanceWindow.js';
import { HEALTH_PROBE_BOUND_MS, noteSettingsOrigin, platformHealth, probeDatabase } from '../lib/platformHealth.js';
import { platformHostOf } from '../lib/platformHost.js';
import { requestHostOf } from '../lib/requestHost.js';

/** What the outage page says when the server holds no live incident notice. */
export const OUTAGE_DEFAULT_WORDS = "We know it's down and we're on it.";

/**
 * GET /api/status: what the closed and outage pages poll. Public, so public facts only: the state, the window's public projection,
 * an outage's reference and times. Memory only: it holds nothing, and when the settings are cached and the last probe is under 15 s
 * old it asks the database nothing. It never waits on the database longer than the probe's bound. It answers platform state, never
 * capabilities.
 *
 * The shape is lib/maintenanceWindow.ts `PlatformStatusAnswer`, which the closed and outage pages read. No address is taken
 * (email dropped from v16.0), so nothing here offers one.
 */
export type PlatformStatus = PlatformStatusAnswer;

/** The settings read inside the probe's bound: a slower one is answered from what this process last knew. */
async function settingsWithinBound(nowMs: number): Promise<MaintenanceFacts> {
    try {
        const { settings, origin } = await withinMs(getPlatformSettingsWithOrigin(), HEALTH_PROBE_BOUND_MS);
        noteSettingsOrigin(origin, nowMs);
        return settings;
    } catch {
        return lastKnownMaintenanceSettings();
    }
}

export async function readPlatformStatus(host: string | string[] | undefined, nowMs: number): Promise<PlatformStatus> {
    const [settings] = await Promise.all([settingsWithinBound(nowMs), probeDatabase(nowMs)]);
    const health = platformHealth();
    // A tenants-only window says nothing on the landing page or the portal, as the boot does.
    const notOurs = !!platformHostOf(host) && maintenanceScopeOf(settings) !== 'platform_wide';
    const phase = notOurs ? 'none' : maintenancePhase(settings, nowMs);
    // Closed before down: a database mid-move in a planned close is the closed page, never the outage page.
    let state: PlatformStatus['state'] = 'up';
    if (phase === 'closed') state = 'closed';
    else if (health.down) state = 'down';
    else if (phase === 'paused') state = 'paused';
    return {
        state,
        window: notOurs ? null : publicWindow(settings, nowMs),
        outage: state === 'down' && health.since
            ? { ref: outageReference(health.since), since: health.since, checkedAt: health.checkedAt, words: lastKnownIncidentWords() ?? OUTAGE_DEFAULT_WORDS }
            : null,
    };
}

export default async function statusFn(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(await readPlatformStatus(requestHostOf(req), Date.now()));
}
