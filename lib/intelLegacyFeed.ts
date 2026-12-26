/**
 * Intelligence: the INTERIM adapter from the v16 reads to the v15 shapes still read. Pure; every rule stays the server's:
 * a row reaches this adapter only because the server cleared it for this reader, and nothing here widens or recomputes
 * anything.
 *
 *   - live bulletins       <- `intel_bulletins` (state live), landed by DataContext (`activeBulletins`);
 *   - the hub figures      <- the Index's figures (records this reader clears, HOSTILE subjects, filed this week), read by
 *                             Intelligence itself while it is open (shell/useIndexFigures.ts).
 *
 * DELETE with the last v15 surface that reads `activeBulletins`: the Intelligence header's bulletin count, the bulletin
 * toast and the action list.
 */
import {
    IntelThreatLevel, UserRole,
    type BulletinDuration, type IntelBulletin, type IntelHubStats, type User,
} from '../types.js';
import type { IntelBulletinRow, IntelIndexFigures, IntelPerson } from './intelReads.js';

const personAsUser = (p: IntelPerson | null): User => ({
    id: p?.id ?? 0,
    discordId: '',
    name: p?.name || 'Unknown',
    avatarUrl: p?.avatarUrl ?? '',
    rsiHandle: '',
    role: UserRole.Member,
    roleId: 0,
    reputation: 0,
    isDuty: false,
    permissions: [],
    createdAt: '',
});

/** A v16 bulletin as the v15 board reads one. */
export function bulletinAsLegacy(b: IntelBulletinRow): IntelBulletin {
    return {
        id: b.id,
        organizationId: '',
        title: b.title,
        body: b.body,
        threatLevel: (Object.values(IntelThreatLevel) as string[]).includes(b.threatLevel) ? b.threatLevel as IntelThreatLevel
            : b.severity === 'hostile' ? IntelThreatLevel.High : b.severity === 'caution' ? IntelThreatLevel.Medium : IntelThreatLevel.Low,
        location: b.location,
        durationMinutes: b.durationMinutes as BulletinDuration,
        // A legacy indefinite bulletin (0) never runs out on the v15 board.
        expiresAt: b.durationMinutes === 0 ? '9999-12-31T23:59:59.000Z' : b.expiresAt,
        classificationLevel: b.level,
        limitingMarkers: b.markers.map((m) => ({ id: m.id, name: m.name, code: m.code ?? '' })),
        createdById: b.author?.id ?? 0,
        ...(b.author ? { createdByUser: personAsUser(b.author) } : {}),
        createdAt: b.createdAt,
        sharedWithAllies: b.sharedWithAllies,
        sourceOrganizationId: b.fromAlly ? 'ally' : null,
        sourceOrganizationName: b.fromAlly?.orgName ?? null,
    };
}

/** The v15 hub figures from the Index's: the records this reader clears, the HOSTILE subjects, records filed this week. */
export function hubStatsOf(f: IntelIndexFigures): IntelHubStats | null {
    if (f.records === null) return null;
    return { totalReports: f.records, criticalCount: f.hostile, recentCount7d: f.filedWeek };
}
