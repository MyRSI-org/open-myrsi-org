// =============================================================================
// The week: `week:read`. A member's week across every module's dated rows, each kind through its own gate; the week has no
// permission of its own and owns nothing.
// =============================================================================
// The dispatcher has already held the session, the org, the Client role id (`week:` is in CLIENT_DENIED_NAMESPACES), the tenant
// context and the lock (a read: LOCK_EXEMPT_ACTIONS). Here: the payload, refused in words when it is anything but `{ scope,
// week, zone?, kinds?, also? }`; the rate (60 a minute per org and member, a 429 in words with one audit record); the zone and
// the window; then the read (lib/db/week/run.ts).

import { BadRequest } from './badRequest.js';
import { RenderableDenial } from '../../lib/errors.js';
import { weekLimiter } from '../../lib/authRateLimit.js';
import { isKnownZone, weekGrid } from '../../lib/dutyWatch.js';
import {
    isWeekAlso, isWeekKind, isWeekScope, WEEK_ALSO, WEEK_KINDS, WEEK_OFFSET_MAX, WEEK_OFFSET_MIN, WEEK_WORDS,
    type WeekAlso, type WeekAnswer, type WeekKind, type WeekScope, type WeekZoneSource,
} from '../../lib/week/kinds.js';
import { runWeek, weekUnreadableDenial } from '../../lib/db/week/run.js';
import type { WeekWindow } from '../../lib/db/week/registry.js';
import { liveGateMaps } from './search.js';
import type { User } from '../../types.js';

/** What the payload may hold: the fields the page sends, and the three the dispatcher writes. */
const PAYLOAD_KEYS: ReadonlySet<string> = new Set(['scope', 'week', 'zone', 'kinds', 'also', 'user', 'userId', 'organizationId']);
const ZONE_MAX = 64;

const refuse = (): never => { throw new BadRequest(WEEK_WORDS.payload); };

/** The kinds asked: absent for every kind, else zero to twelve distinct kinds (zero asks only `also`). */
function kindsOf(raw: unknown): WeekKind[] | null {
    if (raw === undefined) return null;
    if (!Array.isArray(raw) || raw.length > WEEK_KINDS.length || !raw.every(isWeekKind) || new Set(raw).size !== raw.length) return refuse();
    return raw;
}

function alsoOf(raw: unknown): WeekAlso[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > WEEK_ALSO.length || !raw.every(isWeekAlso) || new Set(raw).size !== raw.length) return refuse();
    return raw;
}

const zoneOk = (z: unknown): z is string => typeof z === 'string' && z.length <= ZONE_MAX && isKnownZone(z);

/** The zone: the member's stored zone when Intl reads it, else the device's sent, else UTC; named with its source. */
export function weekZoneOf(stored: unknown, sent: string | undefined): { zone: string; source: WeekZoneSource } {
    if (zoneOk(stored)) return { zone: stored, source: 'profile' };
    if (sent !== undefined && zoneOk(sent)) return { zone: sent, source: 'device' };
    return { zone: 'UTC', source: 'utc' };
}

/** The week `offset` weeks from the one `nowMs` falls in, Monday 00:00 to Monday 00:00 on the zone's wall clock (DST-correct). */
export function weekWindowOf(nowMs: number, zone: string, offset: number): WeekWindow | null {
    const grid = weekGrid(nowMs, zone, offset);
    if (!grid) return null;
    return { zone, from: new Date(grid.startsAt).toISOString(), to: new Date(grid.endsAt).toISOString(), startsMs: grid.startsAt, endsMs: grid.endsAt };
}

interface WeekPayload {
    scope?: unknown;
    week?: unknown;
    zone?: unknown;
    kinds?: unknown;
    also?: unknown;
    user?: User;
    userId?: number;
    organizationId?: string;
}

export const weekActions = {
    'week:read': async (payload: WeekPayload): Promise<WeekAnswer> => {
        const { scope, week, zone, kinds, also, user, organizationId } = payload;
        if (!organizationId) throw new Error('week:read: organizationId is required');
        if (!user || typeof user.id !== 'number') throw new Error('week:read: the viewer is required');
        if (Object.keys(payload).some((k) => !PAYLOAD_KEYS.has(k))) refuse();
        if (!isWeekScope(scope)) return refuse();
        if (typeof week !== 'number' || !Number.isInteger(week) || week < WEEK_OFFSET_MIN || week > WEEK_OFFSET_MAX) return refuse();
        if (zone !== undefined && !zoneOk(zone)) refuse();
        const asked = kindsOf(kinds);
        const extra = alsoOf(also);
        // The owed tag and the declared week are the member's own: Mine only. At least one thing is asked.
        if (extra.length > 0 && scope !== 'mine') refuse();
        if (asked !== null && asked.length === 0 && extra.length === 0) refuse();
        limit(organizationId, user.id);
        const nowMs = Date.now();
        const z = weekZoneOf(user.timezone, zone as string | undefined);
        const window = weekWindowOf(nowMs, z.zone, week);
        if (!window) throw weekUnreadableDenial(organizationId, user.id);
        return runWeek({
            organizationId, viewer: user, scope: scope as WeekScope, window, zoneSource: z.source, kinds: asked, also: extra,
            maps: await liveGateMaps(), nowMs,
        });
    },
};

/** Every well-formed call counts, whatever it finds: the limit says nothing about the rows. */
function limit(organizationId: string, userId: number): void {
    const gate = weekLimiter.check(`${organizationId}:${userId}`);
    if (gate.ok) return;
    throw new RenderableDenial(WEEK_WORDS.rateLimited, {
        auditEvent: 'ratelimit.week.exceeded',
        outcome: 'rate_limited',
        clientCode: 'WEEK_RATE_LIMITED',
        httpStatus: 429,
        fields: { organizationId, userId },
        data: { retryAfter: gate.retryAfter },
    });
}
