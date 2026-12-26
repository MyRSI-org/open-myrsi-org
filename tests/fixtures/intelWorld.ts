// The org the Intelligence write tests share, seeded into tests/fixtures/intelWriteDb.ts.
//
// Members (each a resolved payload.user, with the clearance and markers the writers' ceiling reads from the store too):
// FILER (11) level 1, intel:view + intel:create (a Member) LOW (12) level 1, intel:verify (a verifier cleared to 1)
// HIGH (13) level 3, holds marker 7, intel:verify + warrant:create + warrant:manage MANAGE (14) level 0, intel:manage
// (+ intel:verify, warrant:*): the one clearance bypass ADMIN (15) level 0, admin:access + intel:view + warrant:manage:
// NOT a bypass any more OUTSIDER (99) a member of OTHER Markers: 7 and 8 are this org's, 70 is OTHER's. Places: 501 and
// 502 are catalogue keys.

import type { IntelWriteDb, Row } from './intelWriteDb';
import type { IntelActor } from '../../lib/db/intelRecords';

export const ORG = '00000000-0000-4000-8000-00000000aaaa';
export const OTHER = '00000000-0000-4000-8000-00000000bbbb';

export const FILER = 11;
export const LOW = 12;
export const HIGH = 13;
export const MANAGE = 14;
export const ADMIN = 15;
export const OUTSIDER = 99;

const CLEARANCE: Record<number, number> = { [FILER]: 1, [LOW]: 1, [HIGH]: 3, [MANAGE]: 0, [ADMIN]: 0, [OUTSIDER]: 5 };
const MARKERS: Record<number, number[]> = { [HIGH]: [7] };
const PERMS: Record<number, string[]> = {
    [FILER]: ['intel:view', 'intel:create'],
    [LOW]: ['intel:view', 'intel:create', 'intel:verify'],
    [HIGH]: ['intel:view', 'intel:create', 'intel:verify', 'warrant:create', 'warrant:manage'],
    [MANAGE]: ['intel:view', 'intel:create', 'intel:verify', 'intel:manage', 'warrant:create', 'warrant:manage'],
    [ADMIN]: ['admin:access', 'intel:view', 'intel:create', 'warrant:create', 'warrant:manage'],
    [OUTSIDER]: ['intel:view', 'intel:create', 'intel:verify', 'intel:manage', 'warrant:create', 'warrant:manage'],
};

/** The resolved member as the dispatcher hands it (payload.user). */
export function actor(id: number, over: Partial<IntelActor> = {}): IntelActor {
    return {
        id,
        permissions: PERMS[id] ?? [],
        clearanceLevel: { level: CLEARANCE[id] ?? 0 },
        limitingMarkers: (MARKERS[id] ?? []).map((m) => ({ id: m })),
        ...over,
    };
}

export function seedWorld(db: IntelWriteDb, extra: Record<string, Row[]> = {}): void {
    db.reset();
    const clearanceRow = (level: number) => 900 + level;
    db.tables.security_clearances = [0, 1, 2, 3, 4, 5].map((level) => ({ id: clearanceRow(level), organization_id: ORG, level, name: `L${level}` }));
    db.tables.users = [FILER, LOW, HIGH, MANAGE, ADMIN].map((id): Row => ({
        id, organization_id: ORG, role_id: 2, clearance_level_id: clearanceRow(CLEARANCE[id]), rsi_handle: `member${id}`, deleted_at: null,
    })).concat([{ id: OUTSIDER, organization_id: OTHER, role_id: 2, clearance_level_id: null, rsi_handle: 'outsider', deleted_at: null }]);
    db.tables.user_limiting_markers = Object.entries(MARKERS).flatMap(([u, ms]) => ms.map((m) => ({ user_id: Number(u), marker_id: m })));
    db.tables.security_limiting_markers = [
        { id: 7, organization_id: ORG, name: 'NOFORN', code: 'NOFORN', sync_restricted: false },
        { id: 8, organization_id: ORG, name: 'SEC', code: 'SEC', sync_restricted: true },
        { id: 70, organization_id: OTHER, name: 'THEIRS', code: 'THEIRS', sync_restricted: false },
    ];
    db.tables.platform_locations = [{ id: 501, name: 'Area18', kind: 'city' }, { id: 502, name: 'Lorville', kind: 'city' }];
    db.tables.intel_clock = [{ organization_id: ORG, decay_floor: '2026-01-01T00:00:00.000Z' }];
    for (const [t, rows] of Object.entries(extra)) db.tables[t] = rows;
}

/** A subject row, as 024 keeps it. */
export function subject(id: string, handle: string, over: Row = {}): Row {
    return {
        id, organization_id: ORG, kind: 'person', handle, handle_key: handle.toLowerCase(), request_only: false,
        override_word: null, override_reason: null, override_level: null, override_by: null, override_at: null,
        standing_rev: 0, stale_at: null, created_at: '2026-09-01T00:00:00.000Z', updated_at: '2026-09-01T00:00:00.000Z', ...over,
    };
}

/** A record on a subject's dossier. */
export function record(id: string, subjectId: string, over: Row = {}): Row {
    return {
        id, organization_id: ORG, subject_id: subjectId, target_id: 'Target', subject_type: 'Person', threat_level: 'None',
        summary: 'Seen at the pads.', created_by_id: FILER, classification_level: 0, suggested_level: 0, record_kind: 'report',
        origin: 'local', review_state: 'unverified', sureness: 'first_hand', weightless: false, carried_threat: null,
        accepted_at: null, accepted_by: null, rejected_at: null, rejected_by: null, rejected_reason: null, withdrawn_at: null,
        source_feed_id: null, source_organization_id: null, platform_location_id: null, place_text: null, occurred_at: null,
        task_id: null, request_id: null, bulletin_id: null, ends_at: null, created_at: '2026-10-10T00:00:00.000Z', tags: [], ...over,
    };
}

/** An advisory (a warrants row), open and ours. */
export function advisory(id: string, subjectId: string, over: Row = {}): Row {
    return {
        id, organization_id: ORG, subject_id: subjectId, target_rsi_handle: 'Target', reason: 'Fired on a medevac.',
        action: 'High Caution', status: 'Active', uec_reward: 0, issued_by: HIGH, severity: 'high', instruction: null,
        review_due_at: '2026-11-30T00:00:00.000Z', review_flagged_at: null, closed_at: null, closed_by: null, closed_reason: null,
        classification_level: 0, source_feed_id: null, source_label: null, created_at: '2026-10-01T00:00:00.000Z',
        updated_at: '2026-10-01T00:00:00.000Z', ...over,
    };
}
