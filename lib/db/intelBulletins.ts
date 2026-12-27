/**
 * Intelligence: bulletins. Every bulletin picks a window of 1 minute to 7 days (never the legacy indefinite 0: the writer
 * refuses it in words), counts down, can be renewed and ended, and is filed when it ends. Its severity is one of the
 * threat scale's top three, hostile / caution / watch; a v15 row's None.Critical reads through lib/intelVocab.ts
 * bulletinSeverityOf.
 *
 * A bulletin about a subject writes its dossier record when it is RAISED (record_kind bulletin, weightless, accepted, its
 * `ends_at` the bulletin's end), and renew and end move that `ends_at`: the dossier never depends on the bulletin row
 * (bulletin_id is SET NULL on a delete). Subjectless history lives on the bulletin row.
 *
 * Who: raising is intel:create, the level and caveats within the author's own clearance (assertCanClassify; intel:manage
 * keeps the bypass). Renewing and ending are the author's, intel:verify's or intel:manage's (the map entry is intel:create,
 * checked here), each reading the bulletin; after BULLETIN_UNSIGHTED_RENEWALS renewals with no new sighting only
 * intel:verify may renew. Deleting is intel:manage alone (the v15 author bypass at the dispatcher is gone: an author ends
 * their bulletin instead). "Seen it" (intel:create) is a sighting: it starts the unanswered renewals again.
 *
 * Renew and end reach the ally copies (rows whose source_bulletin_id is ours and whose source org is us).
 */

import { supabase } from './common.js';
import { assertCanClassify, normalizeClassificationLevel } from './actorClearance.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { intelRefusal, intelGone, lineOf, textOf, uuidOf, markersInOrg, broadcastBulletin, bulletinFromAnotherOrg, bulletinUnrestricted, log } from './intelCommon.js';
import { findOrCreateSubject, readableSubject, subjectKindOf, subjectTypeOf, type IntelSubjectRef } from './intelSubjects.js';
import { noticeBulletin, resolveBulletinOwed } from './intelNotices.js';
import { shareBulletinWithAllies } from './intel.js';
import {
    isNewBulletinWindow, isBulletinSeverity, bulletinSeverityOf, BULLETIN_WINDOW_REFUSED, BULLETIN_SEVERITY_REFUSED,
    INTEL_BULLETIN_TITLE_MAX, INTEL_BULLETIN_BODY_MAX, INTEL_SUMMARY_MAX, BULLETIN_UNSIGHTED_RENEWALS, type BulletinSeverity,
} from '../intelVocab.js';
import { bypassesIntelClearance, readerClears } from '../intelAccess.js';
import type { IntelActor } from './intelRecords.js';

const SEALED_LEVEL = 2147483647;

type MarkerEmbed = { marker_id: number }[] | null;
interface BulletinRow {
    id: string;
    title: string;
    body: string;
    threat_level: string;
    location: string | null;
    created_by_id: number | null;
    classification_level: number;
    expires_at: string;
    duration_minutes: number;
    filed_at: string | null;
    renewals: number;
    renewals_unsighted: number;
    subject_id: string | null;
    source_organization_id: string | null;
    source_organization_name: string | null;
    intel_bulletin_limiting_markers: MarkerEmbed;
}
const BULLETIN_COLS = 'id, title, body, threat_level, location, created_by_id, classification_level, expires_at, duration_minutes, filed_at, renewals, renewals_unsighted, subject_id, source_organization_id, source_organization_name, intel_bulletin_limiting_markers(marker_id)';
const markersOf = (m: MarkerEmbed): number[] => [...new Set((m ?? []).map((x) => x.marker_id))].sort((a, b) => a - b);

function windowOf(raw: unknown): number {
    const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    if (!isNewBulletinWindow(n)) throw intelRefusal(BULLETIN_WINDOW_REFUSED, 'BULLETIN_WINDOW', 400);
    return n;
}

function severityOf(raw: unknown): BulletinSeverity {
    if (!isBulletinSeverity(raw)) throw intelRefusal(BULLETIN_SEVERITY_REFUSED, 'BULLETIN_SEVERITY', 400);
    return raw;
}

/** The bulletin, when this actor reads it (level and caveats, or wrote it, or intel:manage); else its ONE 404. */
async function readableBulletin(organizationId: string, rawId: unknown, actor: IntelActor): Promise<BulletinRow & { markers: number[] }> {
    if (!organizationId) throw new Error('readableBulletin: organizationId is required');
    const id = uuidOf(rawId, 'That bulletin is no longer available.', 'BULLETIN_GONE');
    const { data, error } = await supabase.from('intel_bulletins').select(BULLETIN_COLS).eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (error) throw error;
    if (!data) throw intelGone('bulletin', { organizationId });
    const row = data as unknown as BulletinRow;
    const markers = markersOf(row.intel_bulletin_limiting_markers);
    if (!readerClears(actor, { level: row.classification_level, markers, ownerId: row.created_by_id })) throw intelGone('bulletin', { organizationId });
    return { ...row, markers };
}

/** Running: not filed, and its end still ahead (a legacy indefinite one runs until a human acts). */
const isRunning = (b: Pick<BulletinRow, 'filed_at' | 'expires_at' | 'duration_minutes'>, now: number): boolean =>
    b.filed_at === null && (b.duration_minutes === 0 || Date.parse(b.expires_at) > now);

/** Renew or end: the author, intel:verify or intel:manage; an ally's copy is its source's to change. One that a feed brought in
 *  ends here at the end it came with, so nobody here renews it; its source is never told of it, so an officer may end it. */
function assertMayRun(b: BulletinRow, actor: IntelActor, act: 'renew' | 'end'): void {
    if (b.source_organization_id) throw intelRefusal('Only the org that posted this bulletin can renew or end it.', 'BULLETIN_FOREIGN', 403);
    if (act === 'renew' && bulletinFromAnotherOrg(b)) throw intelRefusal('Only the org that posted this bulletin can renew it.', 'BULLETIN_FOREIGN', 403);
    const perms = actor.permissions as string[] | null | undefined;
    const verify = permissionSatisfied(perms, 'intel:verify');
    const manage = permissionSatisfied(perms, 'intel:manage');
    const author = b.created_by_id === actor.id;
    if (!author && !verify && !manage) throw intelRefusal(`Only its author or an intelligence officer can ${act} this bulletin.`, 'BULLETIN_NOT_YOURS', 403);
    // After two renewals with no new sighting, only intel:verify may renew.
    if (act === 'renew' && b.renewals_unsighted >= BULLETIN_UNSIGHTED_RENEWALS && !verify) {
        throw intelRefusal('Renewed twice without a new sighting. Only an intelligence officer can renew it now.', 'BULLETIN_NEEDS_VERIFY', 403);
    }
}

async function addMarkers(bulletinId: string, add: readonly number[]): Promise<void> {
    if (add.length === 0) return;
    const { error } = await supabase.from('intel_bulletin_limiting_markers')
        .upsert(add.map((marker_id) => ({ bulletin_id: bulletinId, marker_id })), { onConflict: 'bulletin_id,marker_id', ignoreDuplicates: true });
    if (error) throw error;
}

export interface RaisePayload {
    title?: unknown;
    body?: unknown;
    severity?: unknown;
    location?: unknown;
    durationMinutes?: unknown;
    classificationLevel?: unknown;
    markerIds?: unknown;
    sharedWithAllies?: unknown;
    subjectId?: unknown;
    handle?: unknown;
    subjectKind?: unknown;
}

/** Raise a bulletin (intel:create). */
export async function raiseBulletin(organizationId: string, actor: IntelActor, p: RaisePayload): Promise<{ id: string; expiresAt: string; subjectId: string | null; recordId: string | null }> {
    if (!organizationId) throw new Error('raiseBulletin: organizationId is required');
    const title = lineOf(p.title, INTEL_BULLETIN_TITLE_MAX, { missing: 'Enter a headline.', tooLong: `Headline can have up to ${INTEL_BULLETIN_TITLE_MAX} characters.`, code: 'BAD_TITLE' }) as string;
    const body = textOf(p.body, INTEL_BULLETIN_BODY_MAX, { missing: 'Enter details.', tooLong: `Details can have up to ${INTEL_BULLETIN_BODY_MAX} characters.`, code: 'BAD_BODY' }) as string;
    const severity = severityOf(p.severity);
    const location = lineOf(p.location, 200, { missing: '', tooLong: 'A location is 200 characters at most.', code: 'BAD_LOCATION' }, false);
    const minutes = windowOf(p.durationMinutes);
    const level = normalizeClassificationLevel(p.classificationLevel);
    const markerIds = await markersInOrg(organizationId, p.markerIds, 'raiseBulletin');
    await assertCanClassify(actor.id, organizationId, { level, markerIds }, { bypass: bypassesIntelClearance(actor.permissions), fnName: 'raiseBulletin' });
    // An ally's copy carries no caveat (they are this org's), so a caveated bulletin is never shared: refused, never copied bare.
    if (p.sharedWithAllies === true && markerIds.length > 0) throw intelRefusal('A bulletin under caveats cannot be shared with allies.', 'BULLETIN_SHARE_CAVEATED', 400);
    let subject: IntelSubjectRef | null = null;
    if (p.subjectId !== undefined && p.subjectId !== null && p.subjectId !== '') subject = await readableSubject(organizationId, p.subjectId, actor);
    else if (p.handle !== undefined && p.handle !== null && p.handle !== '') subject = await findOrCreateSubject(organizationId, subjectKindOf(p.subjectKind), p.handle);

    const now = Date.now();
    const expiresAt = new Date(now + minutes * 60_000).toISOString();
    const sealed = markerIds.length > 0;
    const { data, error } = await supabase.from('intel_bulletins').insert({
        organization_id: organizationId,
        title,
        body,
        threat_level: severity,
        location,
        duration_minutes: minutes,
        expires_at: expiresAt,
        classification_level: sealed ? SEALED_LEVEL : level,
        created_by_id: actor.id,
        shared_with_allies: p.sharedWithAllies === true,
        subject_id: subject?.id ?? null,
        subject_kind: subject?.kind ?? null,
        subject_handle: subject?.handle ?? null,
    }).select('id').single();
    if (error) throw error;
    const id = (data as { id: string }).id;
    let recordId: string | null = null;
    try {
        if (sealed) await addMarkers(id, markerIds);
        if (subject) recordId = await writeDossierRecord(organizationId, actor, { bulletinId: id, subject, title, body, level, markerIds, endsAt: expiresAt });
        if (sealed) {
            const { error: unseal } = await supabase.from('intel_bulletins').update({ classification_level: level }).eq('id', id).eq('organization_id', organizationId);
            if (unseal) throw unseal;
        }
    } catch (err) {
        await supabase.from('intel_bulletins').delete().eq('id', id).eq('organization_id', organizationId);
        if (recordId) await supabase.from('intel_reports').delete().eq('id', recordId).eq('organization_id', organizationId);
        throw err;
    }
    // The live "new bulletin" toast reaches every intel:view socket, so only an unrestricted bulletin announces itself: a
    // classified or caveated one is told to those who clear it on the bell alone; the signal is its id, as on any change.
    broadcastBulletin(organizationId, id, bulletinUnrestricted(level, markerIds) ? { type: 'new_bulletin' } : {});
    await noticeBulletin(organizationId, { id, title, body, severity, location, expiresAt, level, caveated: sealed, markers: markerIds, actorId: actor.id, renewed: false });
    if (p.sharedWithAllies === true) {
        shareBulletinWithAllies(id, organizationId).catch((err: unknown) => log.error('bulletin allies share failed', { organizationId, err }));
    }
    return { id, expiresAt, subjectId: subject?.id ?? null, recordId };
}

/** The bulletin's record on its subject's dossier: weightless, at the bulletin's level and caveats, written sealed. */
async function writeDossierRecord(
    organizationId: string,
    actor: IntelActor,
    b: { bulletinId: string; subject: IntelSubjectRef; title: string; body: string; level: number; markerIds: readonly number[]; endsAt: string },
): Promise<string> {
    const sealed = b.markerIds.length > 0;
    const summary = `${b.title}\n\n${b.body}`.slice(0, INTEL_SUMMARY_MAX);
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('intel_reports').insert({
        organization_id: organizationId,
        subject_id: b.subject.id,
        target_id: b.subject.handle,
        subject_type: subjectTypeOf(b.subject.kind),
        threat_level: 'None',
        summary,
        created_by_id: actor.id,
        classification_level: sealed ? SEALED_LEVEL : b.level,
        record_kind: 'bulletin',
        origin: 'local',
        review_state: 'accepted',
        accepted_at: now,
        weightless: true,
        bulletin_id: b.bulletinId,
        ends_at: b.endsAt,
        tags: [],
    }).select('id').single();
    if (error) throw error;
    const id = (data as { id: string }).id;
    if (sealed) {
        try {
            const { error: m } = await supabase.from('intel_report_limiting_markers')
                .upsert(b.markerIds.map((marker_id) => ({ report_id: id, marker_id })), { onConflict: 'report_id,marker_id', ignoreDuplicates: true });
            if (m) throw m;
            const { error: unseal } = await supabase.from('intel_reports').update({ classification_level: b.level }).eq('id', id).eq('organization_id', organizationId);
            if (unseal) throw unseal;
        } catch (err) {
            // Never leave a half-written record on the dossier: a sealed row the bulletin's own clean-up cannot name.
            const { error: gone } = await supabase.from('intel_reports').delete().eq('id', id).eq('organization_id', organizationId);
            if (gone) log.error('intel: a half-written bulletin record was not removed', { organizationId, err: gone });
            throw err;
        }
    }
    return id;
}

/** Move the dossier record's end and the ally copies' end with the bulletin's. Logged, never thrown (the bulletin moved). */
async function followEnd(organizationId: string, bulletinId: string, expiresAt: string, minutes: number | null): Promise<void> {
    const rec = await supabase.from('intel_reports').update({ ends_at: expiresAt })
        .eq('organization_id', organizationId).eq('bulletin_id', bulletinId).eq('record_kind', 'bulletin');
    if (rec.error) log.warn('intel: a bulletin record did not follow its end', { organizationId, err: rec.error });
    const patch: Record<string, unknown> = { expires_at: expiresAt };
    if (minutes !== null) patch.duration_minutes = minutes;
    const copies = await supabase.from('intel_bulletins').update(patch)
        .eq('source_bulletin_id', bulletinId).eq('source_organization_id', organizationId).is('filed_at', null);
    if (copies.error) log.warn('intel: ally copies did not follow a bulletin', { organizationId, err: copies.error });
}

/** Renew (the author, intel:verify or intel:manage): a fresh window from now; a renewal stamps last_renewed_at. */
export async function renewBulletin(organizationId: string, actor: IntelActor, p: { bulletinId?: unknown; durationMinutes?: unknown }): Promise<{ id: string; expiresAt: string }> {
    const b = await readableBulletin(organizationId, p.bulletinId, actor);
    assertMayRun(b, actor, 'renew');
    const minutes = windowOf(p.durationMinutes);
    const now = Date.now();
    if (!isRunning(b, now)) throw intelRefusal('This bulletin has ended. Post a new one.', 'BULLETIN_ENDED', 409);
    const expiresAt = new Date(now + minutes * 60_000).toISOString();
    const stamp = new Date(now).toISOString();
    const { data, error } = await supabase.from('intel_bulletins').update({
        duration_minutes: minutes,
        expires_at: expiresAt,
        renewals: b.renewals + 1,
        renewals_unsighted: b.renewals_unsighted + 1,
        last_renewed_at: stamp,
        last_renewed_by: actor.id,
        indefinite_flagged_at: null,
    }).eq('id', b.id).eq('organization_id', organizationId).is('filed_at', null).eq('renewals', b.renewals)
        // A sighting that reset the unanswered renewals in between moves the bulletin: this renewal reads it again.
        .eq('renewals_unsighted', b.renewals_unsighted).select('id');
    if (error) throw error;
    if ((data ?? []).length === 0) throw intelRefusal('This bulletin changed while you were renewing it. Reload and try again.', 'BULLETIN_MOVED', 409);
    await followEnd(organizationId, b.id, expiresAt, minutes);
    await resolveBulletinOwed(organizationId, b.id, actor.id);
    broadcastBulletin(organizationId, b.id);
    await noticeBulletin(organizationId, {
        id: b.id, title: b.title, body: b.body, severity: bulletinSeverityOf(b.threat_level), location: b.location, expiresAt,
        level: b.classification_level, caveated: b.markers.length > 0, markers: b.markers, actorId: actor.id, renewed: true,
    });
    return { id: b.id, expiresAt };
}

/** End (the author, intel:verify or intel:manage): ends now and is filed; its dossier record and ally copies end with it. */
export async function endBulletin(organizationId: string, actor: IntelActor, p: { bulletinId?: unknown }): Promise<{ id: string }> {
    const b = await readableBulletin(organizationId, p.bulletinId, actor);
    assertMayRun(b, actor, 'end');
    const now = new Date().toISOString();
    if (!isRunning(b, Date.parse(now))) throw intelRefusal('This bulletin has already ended.', 'BULLETIN_ENDED', 409);
    const { data, error } = await supabase.from('intel_bulletins').update({ expires_at: now, filed_at: now, indefinite_flagged_at: null })
        .eq('id', b.id).eq('organization_id', organizationId).is('filed_at', null).select('id');
    if (error) throw error;
    if ((data ?? []).length === 0) throw intelRefusal('This bulletin has already ended.', 'BULLETIN_ENDED', 409);
    await followEnd(organizationId, b.id, now, null);
    await resolveBulletinOwed(organizationId, b.id, actor.id);
    broadcastBulletin(organizationId, b.id);
    return { id: b.id };
}

/** Delete (intel:manage alone). The dossier record stays (its bulletin_id is cleared by the key); an ally's copy is refused. */
export async function deleteBulletin(organizationId: string, actor: IntelActor, p: { bulletinId?: unknown }): Promise<{ id: string }> {
    const b = await readableBulletin(organizationId, p.bulletinId, actor);
    if (b.source_organization_id) throw intelRefusal('Only the org that posted this bulletin can delete it.', 'BULLETIN_FOREIGN', 403);
    const { data, error } = await supabase.from('intel_bulletins').delete().eq('id', b.id).eq('organization_id', organizationId).select('id');
    if (error) throw error;
    if ((data ?? []).length === 0) throw intelGone('bulletin', { organizationId });
    await resolveBulletinOwed(organizationId, b.id, actor.id);
    broadcastBulletin(organizationId, b.id, { deleted: true });
    return { id: b.id };
}

/** "Seen it" (intel:create): a sighting of a running bulletin; its unanswered renewals start again. */
export async function bulletinSeen(organizationId: string, actor: IntelActor, p: { bulletinId?: unknown }): Promise<{ id: string }> {
    const b = await readableBulletin(organizationId, p.bulletinId, actor);
    if (!isRunning(b, Date.now())) throw intelRefusal('This bulletin has ended.', 'BULLETIN_ENDED', 409);
    if (b.renewals_unsighted > 0) {
        const { error } = await supabase.from('intel_bulletins').update({ renewals_unsighted: 0 })
            .eq('id', b.id).eq('organization_id', organizationId).is('filed_at', null);
        if (error) throw error;
    }
    return { id: b.id };
}
