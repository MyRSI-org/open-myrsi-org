// Bulletins (intel_bulletins). The same gate as a record (its author's own, or its level and every caveat on
// intel_bulletin_limiting_markers), in SQL. A copy from an ally the org blocked, and a feed's import from a blocked feed or a
// blocked partner's feed, are hidden (bulletinsBlockedTree keys an import on its feed's label). Its severity is one of the
// threat scale's top three (bulletinSeverityOf: a v15 row's stored threat mapped). Live is "not filed, and running (or the
// legacy indefinite 0)"; filed is "ended, or run out". The clock is the server's.
import { listMetaOf } from '../../../listMeta.js';
import { clearsOwned, levelOf, type IntelReader } from '../../../intelReader.js';
import { bulletinSeverityOf } from '../../../intelVocab.js';
import { encodeKeyset, type IntelBulletinRow, type IntelBulletinState, type IntelKeyset } from '../../../intelReads.js';
import type { ListMeta } from '../../../../types.js';
import {
    beforeTree, BULLETINS, bulletinsBlockedTree, clearedLegs, IntelReadError, legSelect, markerIdsOf, markersNamed,
    mergeNewestFirst, narrowToLeg, quotedInstant, readBlockedFeedLabels, readBlockedSources, readMarkers, readPeople, requireOrg,
    rowsOf, selectFrom,
} from './common.js';
import { readSubjectRefs } from './advisories.js';

export const BULLETIN_COLS = 'id, title, body, threat_level, location, classification_level, created_by_id, duration_minutes, expires_at, '
    + 'filed_at, renewals, renewals_unsighted, last_renewed_at, subject_id, shared_with_allies, source_organization_id, source_organization_name, created_at, '
    + 'intel_bulletin_limiting_markers(marker_id)';

interface BulletinRaw {
    id: string; title: string; body: string; threat_level: string; location: string | null; classification_level: number | null;
    created_by_id: number | null; duration_minutes: number; expires_at: string; filed_at: string | null; renewals: number | null;
    renewals_unsighted: number | null;
    last_renewed_at: string | null; subject_id: string | null; shared_with_allies: boolean | null;
    source_organization_id: string | null; source_organization_name: string | null; created_at: string;
    intel_bulletin_limiting_markers?: unknown;
}

export const BULLETINS_PAGE_MAX = 100;

/** The state as one logic tree at the server's `now`. */
export function bulletinStateTree(state: IntelBulletinState, now: string): string {
    const at = quotedInstant(now);
    return state === 'live'
        ? `and(filed_at.is.null,or(duration_minutes.eq.0,expires_at.gt.${at}))`
        : `or(filed_at.not.is.null,and(duration_minutes.gt.0,expires_at.lte.${at}))`;
}

const isLive = (r: BulletinRaw, nowMs: number): boolean =>
    r.filed_at === null && (r.duration_minutes === 0 || Date.parse(r.expires_at) > nowMs);

/** A page of the bulletins this reader clears, newest first (optionally one subject's). */
export async function readBulletinsPage(
    organizationId: string, reader: IntelReader,
    q: { state: IntelBulletinState | 'any'; subjectId?: string; before: IntelKeyset | null; limit: number; now: string },
): Promise<{ rows: IntelBulletinRow[]; meta: ListMeta; next: string | null }> {
    requireOrg(organizationId, 'readBulletinsPage');
    const limit = Math.min(Math.max(Math.trunc(q.limit) || 1, 1), BULLETINS_PAGE_MAX);
    const blocked = await readBlockedSources(organizationId);
    const trees: string[] = [];
    const blockedTree = bulletinsBlockedTree(blocked, await readBlockedFeedLabels(organizationId, blocked));
    if (blockedTree) trees.push(blockedTree);
    if (q.state !== 'any') trees.push(bulletinStateTree(q.state, q.now));
    if (q.before) trees.push(beforeTree('created_at', q.before));
    const legs = await Promise.all(clearedLegs(reader).map(async (leg) => {
        let base = selectFrom('intel_bulletins', legSelect(BULLETIN_COLS, leg, BULLETINS)).eq('organization_id', organizationId);
        if (q.subjectId !== undefined) base = base.eq('subject_id', q.subjectId);
        return rowsOf<BulletinRaw>(await narrowToLeg(base, leg, BULLETINS, reader, trees)
            .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit + 1), 'the bulletins');
    }));
    const merged = mergeNewestFirst(legs, (r) => r.created_at, (r) => r.id, limit + 1);
    const page = merged.slice(0, limit);
    const last = page[page.length - 1];
    const rows = await hydrateBulletins(organizationId, reader, page, q.now);
    return { rows, meta: listMetaOf(rows, limit, (r) => r.createdAt), next: merged.length > limit && last ? encodeKeyset({ at: last.created_at, id: last.id }) : null };
}

async function hydrateBulletins(organizationId: string, reader: IntelReader, rows: readonly BulletinRaw[], now: string): Promise<IntelBulletinRow[]> {
    if (rows.length === 0) return [];
    const nowMs = Date.parse(now);
    const [people, markers, subjects] = await Promise.all([
        readPeople(organizationId, rows.map((r) => r.created_by_id)),
        readMarkers(organizationId, rows.flatMap((r) => markerIdsOf(r.intel_bulletin_limiting_markers))),
        readSubjectRefs(organizationId, [...new Set(rows.map((r) => r.subject_id).filter((v): v is string => typeof v === 'string'))]),
    ]);
    return rows.map((r): IntelBulletinRow => {
        const ids = markerIdsOf(r.intel_bulletin_limiting_markers);
        if (!clearsOwned(reader, { level: r.classification_level, markers: ids, ownerId: r.created_by_id })) throw new IntelReadError('a bulletin the reader does not clear');
        // From a partner: an ally's copy (its source org), or a feed's import (no author, its feed's label).
        const fromAlly = r.source_organization_id !== null || (r.created_by_id === null && r.source_organization_name !== null);
        return {
            id: r.id,
            title: r.title,
            body: r.body,
            severity: bulletinSeverityOf(r.threat_level),
            threatLevel: r.threat_level,
            location: r.location,
            level: levelOf(r.classification_level),
            markers: markersNamed(ids, markers),
            durationMinutes: r.duration_minutes,
            expiresAt: r.expires_at,
            filedAt: r.filed_at,
            live: isLive(r, nowMs),
            renewals: r.renewals ?? 0,
            renewalsUnsighted: r.renewals_unsighted ?? 0,
            lastRenewedAt: r.last_renewed_at,
            subject: r.subject_id ? subjects.get(r.subject_id) ?? null : null,
            author: fromAlly || r.created_by_id === null ? null : people.get(r.created_by_id) ?? null,
            own: reader.id !== null && r.created_by_id === reader.id,
            sharedWithAllies: r.shared_with_allies === true,
            fromAlly: fromAlly ? { orgName: r.source_organization_name } : null,
            createdAt: r.created_at,
        };
    });
}
