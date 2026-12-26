// `people_onboarding` (hr:recruiter, the map's gate): the open tracks (no verdict yet), accepted-not-started included,
// oldest first, keyset-paged (`accepted_at|id`), with the org's checklist and each track's ticks. No case content: a track
// names its member, and its case by id only where the viewer reads that case in full or as its row (caseAccess); a
// withheld case's id would join the register's withheld row to its subject, so it is sent as null. Strict; the tracks'
// meta rides because the filter is all SQL (nulling an id drops no row). The sponsor's word rides only for a reader who
// may give the verdict (hr:manager) or the track's own sponsor, never on the reader's own track; for anyone else the key
// is absent. `people_onboarding?id=` is one open track by its id (the case file's outcome, which names the id its case
// read carried): the same gate, columns and projection, or none.

import { supabase } from '../common.js';
import { listMetaOf } from '../../listMeta.js';
import type { ListMeta, OnboardingSponsorWord } from '../../../types.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { CASE_AUTH_SELECT, type CaseAuthRow } from '../caseAccess.js';
import { createdCursorOf, type CreatedCursor } from '../../peopleOpsReads.js';
import { chunks, isId, plainUuid, quotedInstant, requireOrg, rowsOf, type CaseActor } from './common.js';
import { readCaseAccessMany } from './access.js';

export const ONBOARDING_TRACKS_MAX = 100;
export const CHECKLIST_MAX = 100;

const TRACK_SELECT = 'id, user_id, case_id, accepted_at, started_at, ends_at, sponsor_user_id, extended_at, extension_reason, sponsor_word, sponsor_word_at';
/** Who gives the verdict (lib/db/hrOnboarding.ts ONBOARDING_PERMISSION): the reader of the sponsor's word besides the sponsor. */
export const SPONSOR_WORD_READER = 'hr:manager' as const;

export interface OnboardingTrackRow {
    id: string;
    userId: number;
    caseId: string | null;
    acceptedAt: string;
    startedAt: string | null;
    endsAt: string | null;
    sponsorUserId: number | null;
    extendedAt: string | null;
    extensionReason: string | null;
    tickedItemIds: string[];
    /** Present only for a reader of the word (null: none written). */
    sponsorWord?: OnboardingSponsorWord | null;
}
export interface ChecklistItemRow { id: string; label: string; position: number }
export interface Onboarding { tracks: OnboardingTrackRow[]; tracksMeta: ListMeta | null; tracksNext: string | null; checklist: ChecklistItemRow[] }

/** The org's live checklist, in order. Strict; a list past its ceiling refuses rather than cut. */
export async function readChecklist(organizationId: string): Promise<ChecklistItemRow[]> {
    const rows = rowsOf<Record<string, unknown>>(await supabase.from('hr_onboarding_checklist_items')
        .select('id, label, position')
        .eq('organization_id', organizationId)
        .is('archived_at', null)
        .order('position', { ascending: true })
        .order('id', { ascending: true })
        .limit(CHECKLIST_MAX + 1), 'the onboarding checklist');
    if (rows.length > CHECKLIST_MAX) throw new Error('readChecklist: the checklist is past its ceiling');
    return rows.map((r) => ({ id: String(r.id), label: String(r.label ?? ''), position: Number(r.position) }));
}

export interface OnboardingQuery { limit: number; after: CreatedCursor | null }

/** The case ids among these the viewer reads in full or as its row (caseAccess); any other is never sent. */
async function readableCaseIds(organizationId: string, actor: CaseActor, ids: readonly string[]): Promise<Set<string>> {
    const cases: CaseAuthRow[] = [];
    for (const chunk of chunks([...new Set(ids)])) {
        cases.push(...rowsOf<CaseAuthRow>(await supabase.from('hr_applications')
            .select(CASE_AUTH_SELECT)
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the tracks\' cases'));
    }
    const access = await readCaseAccessMany(organizationId, actor, cases);
    return new Set(cases.filter((c) => {
        const level = access.get(c.id)?.level;
        return level === 'full' || level === 'row';
    }).map((c) => c.id));
}

/** The word's readers: the verdict's rung or the track's own sponsor, while there is a sponsor; never the member. */
function mayReadWord(r: Record<string, unknown>, viewerId: number, reviewer: boolean): boolean {
    if (!isId(r.sponsor_user_id) || r.user_id === viewerId) return false;
    return reviewer || r.sponsor_user_id === viewerId;
}

const wordOf = (r: Record<string, unknown>): OnboardingSponsorWord | null =>
    typeof r.sponsor_word === 'string' && r.sponsor_word.length > 0 && typeof r.sponsor_word_at === 'string'
        ? { text: r.sponsor_word, at: r.sponsor_word_at } : null;

/**
 * The tracks as this reader may read them: each one's ticks, its case by id only where the viewer reads that case in full
 * or as its row, and the sponsor's word only for its readers. The list's and the one track's projection alike. Strict.
 */
async function projectTracks(organizationId: string, actor: CaseActor, rows: ReadonlyArray<Record<string, unknown>>): Promise<OnboardingTrackRow[]> {
    const ticks = new Map<string, string[]>();
    for (const ids of chunks(rows.map((r) => String(r.id)))) {
        const found = rowsOf<{ track_id: string; item_id: string }>(await supabase.from('hr_onboarding_ticks')
            .select('track_id, item_id')
            .eq('organization_id', organizationId)
            .in('track_id', ids)
            .order('track_id', { ascending: true })
            .limit(1000), 'the onboarding ticks');
        if (found.length >= 1000) throw new Error('readOnboarding: too many ticks to read whole');
        for (const t of found) ticks.set(t.track_id, [...(ticks.get(t.track_id) ?? []), t.item_id]);
    }
    const caseIds = rows.map((r) => r.case_id).filter((id): id is string => typeof id === 'string');
    const readable = caseIds.length > 0 ? await readableCaseIds(organizationId, actor, caseIds) : new Set<string>();
    const reviewer = permissionSatisfied(actor.permissions, SPONSOR_WORD_READER);
    return rows.filter((r) => isId(r.user_id)).map((r) => ({
        id: String(r.id),
        userId: r.user_id as number,
        // A withheld (or unseen) case's id would join the register's withheld row to this member: never sent.
        caseId: typeof r.case_id === 'string' && readable.has(r.case_id) ? r.case_id : null,
        acceptedAt: String(r.accepted_at),
        startedAt: typeof r.started_at === 'string' ? r.started_at : null,
        endsAt: typeof r.ends_at === 'string' ? r.ends_at : null,
        sponsorUserId: isId(r.sponsor_user_id) ? r.sponsor_user_id : null,
        extendedAt: typeof r.extended_at === 'string' ? r.extended_at : null,
        extensionReason: typeof r.extension_reason === 'string' ? r.extension_reason : null,
        tickedItemIds: ticks.get(String(r.id)) ?? [],
        ...(mayReadWord(r, actor.userId, reviewer) ? { sponsorWord: wordOf(r) } : {}),
    }));
}

export async function readOnboarding(organizationId: string, actor: CaseActor, q: OnboardingQuery): Promise<Onboarding> {
    requireOrg('readOnboarding', organizationId);
    const limit = Math.min(Math.max(Math.trunc(q.limit) || 25, 1), ONBOARDING_TRACKS_MAX);
    let trackQuery = supabase.from('hr_onboarding_tracks')
        .select(TRACK_SELECT)
        .eq('organization_id', organizationId)
        .is('verdict', null);
    if (q.after) {
        const t = quotedInstant(q.after.at);
        const id = plainUuid(q.after.id);
        trackQuery = trackQuery.or(`accepted_at.gt.${t},and(accepted_at.eq.${t},id.gt.${id})`);
    }
    const [trackRows, checklist] = await Promise.all([
        trackQuery.order('accepted_at', { ascending: true }).order('id', { ascending: true }).limit(limit + 1),
        readChecklist(organizationId),
    ]);
    const read = rowsOf<Record<string, unknown>>(trackRows, 'the onboarding tracks');
    const rows = read.slice(0, limit);
    const tracks = await projectTracks(organizationId, actor, rows);
    const last = rows[rows.length - 1];
    return {
        tracks,
        tracksMeta: tracks.length === rows.length ? listMetaOf(tracks, limit) : null,
        tracksNext: read.length > limit && last ? createdCursorOf({ createdAt: String(last.accepted_at), id: String(last.id) }) : null,
        checklist,
    };
}

/**
 * One OPEN track by its id (`people_onboarding?id=`, the list's gate): this org's and with no verdict yet, as the list
 * projects it, with the org's checklist; null when there is none such (ended, another org's, or no track), and then no
 * checklist is read. Strict.
 */
export async function readOnboardingTrack(organizationId: string, actor: CaseActor, trackId: string): Promise<{ track: OnboardingTrackRow; checklist: ChecklistItemRow[] } | null> {
    requireOrg('readOnboardingTrack', organizationId);
    const rows = rowsOf<Record<string, unknown>>(await supabase.from('hr_onboarding_tracks')
        .select(TRACK_SELECT)
        .eq('organization_id', organizationId)
        .eq('id', trackId)
        .is('verdict', null)
        .limit(1), 'the onboarding track');
    const [track] = await projectTracks(organizationId, actor, rows);
    if (!track) return null;
    return { track, checklist: await readChecklist(organizationId) };
}

/** One open track the week draws in The org: its member, its sponsor and its end. */
export interface WeekOrgTrack { id: string; userId: number; sponsorUserId: number | null; endsAt: string }

/**
 * The week (hr:recruiter, the page's gate): this page's open tracks (no verdict yet, TRACK_SELECT) whose end falls in the
 * week, in SQL before the cut, the earliest first, at cap+1. An accepted track not yet started has no end and no place. The
 * row is the review's day and its member: never the checklist, an extension reason or the sponsor's word. Strict: a failed
 * read throws its code alone.
 */
export async function readWeekOrgOnboarding(organizationId: string, ask: { from: string; to: string; cap: number }): Promise<{ rows: WeekOrgTrack[]; more: boolean }> {
    requireOrg('readWeekOrgOnboarding', organizationId);
    const cap = Math.min(Math.max(Math.trunc(ask.cap) || 1, 1), 999);
    const read = rowsOf<Record<string, unknown>>(await supabase.from('hr_onboarding_tracks')
        .select(TRACK_SELECT)
        .eq('organization_id', organizationId)
        .is('verdict', null)
        .gte('ends_at', ask.from)
        .lt('ends_at', ask.to)
        .order('ends_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(cap + 1), 'the onboarding tracks');
    const rows: WeekOrgTrack[] = [];
    for (const r of read.slice(0, cap)) {
        if (!isId(r.user_id) || typeof r.ends_at !== 'string') continue;
        rows.push({ id: String(r.id), userId: r.user_id, sponsorUserId: isId(r.sponsor_user_id) ? r.sponsor_user_id : null, endsAt: r.ends_at });
    }
    return { rows, more: read.length > cap };
}
