// A track opens with the hire (lib/db/hrRecruitment.ts): the v16 accept opens it STARTED with the named sponsor carried; the
// v15 board's Hired and hr:open_track open it "accepted, not started", and here a human starts it (the org's probation length
// from that day). A sponsor is assigned, the org's checklist is ticked, and the probation ends in one of three verdicts:
// Confirm, Extend once (the org's length, a reason, the new date), or Part ways. Demote stays on the member record, never here.
//
// Part ways goes through lib/db/departure.ts recordOrOweDeparture: an actor holding personnel:record_departure departs
// the member in the same act; without it the verdict is recorded and the departure is owed to that permission's holders
// (`member_departure`). The verdict is claimed first and put back if the departure act refuses, so a refused Part ways
// leaves nothing behind.
//
// Every writer: hr:manager (re-checked here against the RESOLVED set; the checklist tick also lets the track's sponsor),
// the track read org-scoped (missing or another org's: ONE 404), every client id asserted in the org, never on your own
// track, refusals in words, ids only, the id-only `hr_update { kind: 'onboarding' }`. Owed work: `hr_sponsor_needed`
// (raised by lib/db/departureNotices.ts sponsorLeftHook) is resolved by a sponsor assigned and by the track ending;
// `hr_probation_review` (raised by people_ops_daily at the end date) is resolved by every verdict, Extend included.
//
// The sponsor's word: the track's own sponsor, and nobody else, writes a short recommendation for the review while the
// track is open; a sponsor assigned or changed starts it blank, so it is always the current sponsor's.

import { supabase, broadcastToOrg, getSystemRoles } from './common.js';
import { RenderableDenial, SecurityDenial, clientRoleUnplacedDenial } from '../errors.js';
import { recordGoneDenial } from './recordGone.js';
import { notify } from './notifications.js';
import { readMemberStanding, isCaseId, type CaseActor } from './caseAccess.js';
import { resolveProbationReview, resolveSponsorNeeded } from './departureNotices.js';
import { recordOrOweDeparture } from './departure.js';
import { assertCanChangeRoleOf } from './users.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { probationDaysOf } from './acceptCarry.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.hrOnboarding' });

export type { CaseActor } from './caseAccess.js';

/** Who runs onboarding: People Ops' manager rung (hr:admin satisfies it through the ladder). */
export const ONBOARDING_PERMISSION = 'hr:manager' as const;
export const VERDICT_REASON_MAX = 500;
/** The sponsor's word's bound (059's CHECK). */
export const SPONSOR_WORD_MAX = 500;
export const PROBATION_VERDICTS = ['confirm', 'extend', 'part_ways'] as const;
export type ProbationVerdict = typeof PROBATION_VERDICTS[number];

const DAY_MS = 86_400_000;

export const ONBOARDING_WORDS = Object.freeze({
    notFound: "That onboarding wasn't found.",
    noPermission: "You don't have permission to do that.",
    ownTrack: "You can't act on your own onboarding.",
    ended: 'This onboarding is decided.',
    notStarted: 'Start onboarding first.',
    started: 'Onboarding has already started.',
    memberLeft: 'They have left the org.',
    sponsorNotMember: 'A sponsor is a member of the organisation.',
    sponsorSelf: "They can't sponsor themselves.",
    sameSponsor: 'They already sponsor this member.',
    itemGone: "That item isn't on the checklist.",
    extendedOnce: 'Probation is extended once only.',
    reason: `Give a reason (up to ${VERDICT_REASON_MAX} characters).`,
    verdict: 'Choose confirm, extend or part ways.',
    ticked: 'Choose whether the item is done.',
    changed: 'The onboarding changed while you were on it. Reload to see it.',
    sponsorWord: `Keep the comment to ${SPONSOR_WORD_MAX} characters.`,
    clientNotOnboarded: 'Clients are not onboarded. Promote them to member first.',
    alreadyOpen: 'They already have an open onboarding.',
    atOrAbove: "You can't put someone at or above your own level on probation.",
    above: "You can't decide the probation of someone above your own level.",
} as const);

/** The notices (fyi, about_me, bell, generic). */
export const ONBOARDING_NOTICE_WORDS = Object.freeze({
    sponsorToMember: { title: 'Your sponsor was assigned', body: 'Open your record to see who.' },
    sponsorToSponsor: { title: 'You are sponsoring a new member', body: 'Open their record to see their onboarding.' },
    verdictToMember: { title: 'Your probation was decided', body: 'Open your record to see it.' },
    verdictToSponsor: { title: 'A probation you sponsor was decided', body: 'Open their record to see it.' },
});
const ONBOARDING_NOTICE_SOURCE = 'hr_onboarding' as const;

type Fields = Record<string, unknown>;
const deny = (words: string, httpStatus: number, clientCode: string, fields: Fields) =>
    new RenderableDenial(words, {
        auditEvent: httpStatus === 403 ? 'authz.hr_onboarding.denied' : httpStatus === 404 ? 'hr.onboarding.not_found' : 'hr.onboarding.refused',
        outcome: httpStatus === 403 ? 'denied' : 'refused',
        clientCode, httpStatus, fields,
    });

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const rowsOf = <T>(data: unknown): T[] => (Array.isArray(data) ? data as T[] : []);
const recordLink = (memberId: number) => `?view=member-record&member=${memberId}`;

const TRACK_SELECT = 'id, user_id, case_id, started_at, ends_at, sponsor_user_id, extended_at, verdict';
interface TrackRow {
    id: string;
    user_id: number;
    case_id: string | null;
    started_at: string | null;
    ends_at: string | null;
    sponsor_user_id: number | null;
    extended_at: string | null;
    verdict: string | null;
}

function assertActor(fn: string, organizationId: string, actor: CaseActor): Fields {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!actor || !isId(actor.userId) || !Array.isArray(actor.permissions)) throw new Error(`${fn}: the actor is required`);
    return { fn, organizationId, userId: actor.userId };
}

/** The track, org-scoped. Missing, another org's or a malformed id: ONE 404. Strict. */
async function readTrack(fn: string, organizationId: string, trackId: unknown, fields: Fields): Promise<TrackRow> {
    const notFound = () => deny(ONBOARDING_WORDS.notFound, 404, 'ONBOARDING_NOT_FOUND', fields);
    if (!isCaseId(trackId)) throw notFound();
    const { data, error } = await supabase.from('hr_onboarding_tracks').select(TRACK_SELECT)
        .eq('organization_id', organizationId).eq('id', trackId).maybeSingle();
    if (error) throw new Error(`${fn}: ${error.code ?? 'track read failed'}`);
    if (!data) throw notFound();
    return data as TrackRow;
}

/** The common gate: the permission, the track, never your own, still open, its member still a member. */
async function authorizeTrack(fn: string, organizationId: string, actor: CaseActor, trackId: unknown): Promise<{ track: TrackRow; fields: Fields }> {
    const fields = assertActor(fn, organizationId, actor);
    if (!permissionSatisfied(actor.permissions, ONBOARDING_PERMISSION)) throw deny(ONBOARDING_WORDS.noPermission, 403, 'ONBOARDING_PERMISSION', fields);
    const track = await readTrack(fn, organizationId, trackId, fields);
    const f = { ...fields, trackId: track.id };
    if (track.user_id === actor.userId) throw deny(ONBOARDING_WORDS.ownTrack, 403, 'ONBOARDING_OWN', f);
    if (track.verdict !== null) throw deny(ONBOARDING_WORDS.ended, 409, 'ONBOARDING_ENDED', f);
    await assertMemberStays(organizationId, track.user_id, f);
    return { track, fields: f };
}

async function assertMemberStays(organizationId: string, memberId: number, fields: Fields): Promise<void> {
    const standing = await readMemberStanding(organizationId, memberId);
    if (standing.isClient || standing.departed) throw deny(ONBOARDING_WORDS.memberLeft, 409, 'ONBOARDING_MEMBER_LEFT', fields);
}

/**
 * A failed read refuses as that rule does. Two strengths: opening (default) a member at or above the actor's own tier is
 * not put on probation: hr:open_track, and a hire that
 *             opens a track for a member already here (the v16 accept, the v15 board's Hired);
 *   `peers`   on a track already open (Start, Extend, Part ways) only a member strictly above the actor is refused, judged
 *             on the member's tier now: the track's opener was judged, not whoever runs it, and nothing ends a track when
 *             its member is raised. A Member-tier People Ops manager runs the probation of the peer their hire made (the
 *             hire's promote judged them above the Client); nobody runs the probation of someone above them.
 */
export async function assertBelowActor(organizationId: string, actor: Pick<CaseActor, 'userId'>, memberId: number, fields: Fields, opts: { peers?: boolean } = {}): Promise<void> {
    const peers = opts.peers === true;
    try {
        await assertCanChangeRoleOf({ id: actor.userId }, memberId, organizationId, { departure: true, peers });
    } catch (err) {
        if (err instanceof RenderableDenial && err.clientCode === 'ROLE_CHANGE_TIER') {
            throw deny(peers ? ONBOARDING_WORDS.above : ONBOARDING_WORDS.atOrAbove, 403, 'ONBOARDING_TIER', fields);
        }
        throw err;
    }
}

const onboardingChanged = (organizationId: string) => void broadcastToOrg(organizationId, 'hr_update', { kind: 'onboarding' });

/** A personal fyi: bell only, signalling nobody. Best-effort. */
async function tell(organizationId: string, userId: number | null, words: { title: string; body: string }, link: string, trackId: string): Promise<void> {
    if (!isId(userId)) return;
    try {
        await notify({
            organizationId, to: { users: [userId] }, kind: 'fyi', category: 'about_me', type: ONBOARDING_NOTICE_SOURCE,
            source: ONBOARDING_NOTICE_SOURCE, sourceId: trackId, title: words.title, body: words.body, link, push: false, signal: 'none',
        });
    } catch (err) {
        log.warn('onboarding: a member could not be told', { organizationId, err });
    }
}

// ── Open by hand ───────────────────────────────────────────────

/**
 * hr:open_track: a track for a member already here (promoted from Client, raised by Discord sync, accepted before they had an account), opened "accepted, not started" as a hire's is (accepted_at
 * now, no case). The member is read in the org (missing or another org's: the ONE 404); never yourself, a Client by the system Client ROLE ID (an unplaced Client role refuses), a member who left
 * or a deleted account, nor a member at or above the actor's own tier. 028's one-open index holds a second open track: refused 409 in words, read first and held by the index on a race. Signals
 * the id-less `hr_update { kind: 'onboarding' }`.
 */
export async function openTrack(organizationId: string, actor: CaseActor, input: { memberId?: unknown }): Promise<{ trackId: string }> {
    const fields = assertActor('openTrack', organizationId, actor);
    if (!permissionSatisfied(actor.permissions, ONBOARDING_PERMISSION)) throw deny(ONBOARDING_WORDS.noPermission, 403, 'ONBOARDING_PERMISSION', fields);
    const memberId = input.memberId;
    if (!isId(memberId)) throw recordGoneDenial(organizationId, { fn: 'openTrack', userId: actor.userId });
    const [{ data: m, error: me }, roles] = await Promise.all([
        supabase.from('users').select('id, role_id, departed_at, deleted_at').eq('organization_id', organizationId).eq('id', memberId).maybeSingle(),
        getSystemRoles(organizationId),
    ]);
    if (me) throw new Error(`openTrack: ${me.code ?? 'member read failed'}`);
    const member = m as { role_id: number | null; departed_at: string | null; deleted_at: string | null } | null;
    if (!member) throw recordGoneDenial(organizationId, { fn: 'openTrack', userId: actor.userId, targetUserId: memberId });
    const f = { ...fields, targetUserId: memberId };
    if (memberId === actor.userId) throw deny(ONBOARDING_WORDS.ownTrack, 403, 'ONBOARDING_OWN', f);
    const clientRoleId = roles?.client?.id;
    if (typeof clientRoleId !== 'number') throw clientRoleUnplacedDenial(f);
    if (member.deleted_at || member.departed_at) throw deny(ONBOARDING_WORDS.memberLeft, 409, 'ONBOARDING_MEMBER_LEFT', f);
    if (member.role_id === null || member.role_id === clientRoleId) throw deny(ONBOARDING_WORDS.clientNotOnboarded, 409, 'ONBOARDING_CLIENT', f);
    await assertBelowActor(organizationId, actor, memberId, f);

    const { data: open, error: oe } = await supabase.from('hr_onboarding_tracks').select('id')
        .eq('organization_id', organizationId).eq('user_id', memberId).is('verdict', null).limit(1);
    if (oe) throw new Error(`openTrack: ${oe.code ?? 'track read failed'}`);
    if (rowsOf(open).length > 0) throw deny(ONBOARDING_WORDS.alreadyOpen, 409, 'ONBOARDING_OPEN', f);

    const { data, error } = await supabase.from('hr_onboarding_tracks')
        .insert({ organization_id: organizationId, user_id: memberId, case_id: null, accepted_at: new Date().toISOString() })
        .select('id').maybeSingle();
    // 23505: hr_onboarding_tracks_one_open, a track opened between the read and the write.
    if (error?.code === '23505') throw deny(ONBOARDING_WORDS.alreadyOpen, 409, 'ONBOARDING_OPEN', f);
    if (error) throw new Error(`openTrack: ${error.code ?? 'write failed'}`);
    const trackId = (data as { id?: unknown } | null)?.id;
    if (trackId === undefined || trackId === null) throw new Error('openTrack: the track was not returned');
    onboardingChanged(organizationId);
    return { trackId: String(trackId) };
}

// ── Start ───────────────────────────────────────────────────────────────────────

/** hr:start_onboarding: an accepted-not-started track starts now, its end the org's probation length away; never for a member above the actor. */
export async function startOnboarding(organizationId: string, actor: CaseActor, input: { trackId?: unknown }): Promise<{ trackId: string; endsAt: string }> {
    const { track, fields } = await authorizeTrack('startOnboarding', organizationId, actor, input.trackId);
    if (track.started_at !== null) throw deny(ONBOARDING_WORDS.started, 409, 'ONBOARDING_STARTED', fields);
    await assertBelowActor(organizationId, actor, track.user_id, fields, { peers: true });
    const days = await probationDaysOf(organizationId);
    const now = Date.now();
    const startedAt = new Date(now).toISOString();
    const endsAt = new Date(now + days * DAY_MS).toISOString();
    const { data, error } = await supabase.from('hr_onboarding_tracks')
        .update({ started_at: startedAt, started_by: actor.userId, ends_at: endsAt })
        .eq('organization_id', organizationId).eq('id', track.id).is('started_at', null).is('verdict', null).select('id');
    if (error) throw new Error(`startOnboarding: ${error.code ?? 'write failed'}`);
    if (rowsOf(data).length === 0) throw deny(ONBOARDING_WORDS.changed, 409, 'ONBOARDING_CHANGED', fields);
    onboardingChanged(organizationId);
    return { trackId: track.id, endsAt };
}

// ── The sponsor ─────────────────────────────────────────────────────────

/**
 * hr:assign_sponsor: a live member (never a Client, someone who left, or the member themselves) sponsors the track, set or
 * changed (compare-and-set on the sponsor it replaces). Resolves the track's "Assign a sponsor". Member and sponsor told.
 */
export async function assignSponsor(organizationId: string, actor: CaseActor, input: { trackId?: unknown; sponsorUserId?: unknown }): Promise<{ trackId: string; sponsorUserId: number }> {
    const { track, fields } = await authorizeTrack('assignSponsor', organizationId, actor, input.trackId);
    const sponsorId = input.sponsorUserId;
    if (!isId(sponsorId)) throw deny(ONBOARDING_WORDS.sponsorNotMember, 400, 'ONBOARDING_INVALID', fields);
    const { data: s, error: se } = await supabase.from('users').select('id').eq('organization_id', organizationId).eq('id', sponsorId).maybeSingle();
    if (se) throw new Error(`assignSponsor: ${se.code ?? 'sponsor read failed'}`);
    if (!s) {
        throw new SecurityDenial(ONBOARDING_WORDS.sponsorNotMember, { auditEvent: 'authz.cross_org.denied', fields: { fn: 'assignSponsor', organizationId, userId: actor.userId } });
    }
    if (sponsorId === track.user_id) throw deny(ONBOARDING_WORDS.sponsorSelf, 400, 'ONBOARDING_INVALID', fields);
    const standing = await readMemberStanding(organizationId, sponsorId);
    if (standing.isClient || standing.departed) throw deny(ONBOARDING_WORDS.sponsorNotMember, 400, 'ONBOARDING_INVALID', fields);
    if (track.sponsor_user_id === sponsorId) throw deny(ONBOARDING_WORDS.sameSponsor, 409, 'ONBOARDING_SAME_SPONSOR', fields);

    let q = supabase.from('hr_onboarding_tracks')
        // A new sponsor starts with no word: the one written was the last sponsor's (059).
        .update({ sponsor_user_id: sponsorId, sponsor_set_by: actor.userId, sponsor_set_at: new Date().toISOString(), sponsor_word: null, sponsor_word_at: null })
        .eq('organization_id', organizationId).eq('id', track.id).is('verdict', null);
    q = track.sponsor_user_id === null ? q.is('sponsor_user_id', null) : q.eq('sponsor_user_id', track.sponsor_user_id);
    const { data, error } = await q.select('id');
    if (error) throw new Error(`assignSponsor: ${error.code ?? 'write failed'}`);
    if (rowsOf(data).length === 0) throw deny(ONBOARDING_WORDS.changed, 409, 'ONBOARDING_CHANGED', fields);

    await resolveSponsorNeeded(organizationId, track.id, { by: 'user', userId: actor.userId });
    await tellSponsorAssigned(organizationId, track.id, track.user_id, sponsorId);
    onboardingChanged(organizationId);
    return { trackId: track.id, sponsorUserId: sponsorId };
}

/**
 * A sponsor set on a track: the member and the sponsor told (fyi, about_me, bell, generic, signalling nobody). ONE path for
 * hr:assign_sponsor and the accept that carries the applicant's named sponsor (lib/db/hrRecruitment.ts). Best-effort.
 */
export async function tellSponsorAssigned(organizationId: string, trackId: string, memberId: number, sponsorId: number): Promise<void> {
    await tell(organizationId, memberId, ONBOARDING_NOTICE_WORDS.sponsorToMember, 'me', trackId);
    await tell(organizationId, sponsorId, ONBOARDING_NOTICE_WORDS.sponsorToSponsor, recordLink(memberId), trackId);
}

// ── The checklist ───────────────────────────────────────────────────────────────

/**
 * hr:tick_checklist (any session at the map; checked here): hr:manager, or the track's own sponsor, ticks or unticks one of
 * the org's live items on an open track. A tick is one row (028's unique pair: a second tick is the same answer).
 */
export async function tickChecklist(organizationId: string, actor: CaseActor, input: { trackId?: unknown; itemId?: unknown; ticked?: unknown }): Promise<{ trackId: string; itemId: string; ticked: boolean }> {
    const base = assertActor('tickChecklist', organizationId, actor);
    const track = await readTrack('tickChecklist', organizationId, input.trackId, base);
    const fields = { ...base, trackId: track.id };
    const manager = permissionSatisfied(actor.permissions, ONBOARDING_PERMISSION);
    // Not the manager rung and not this track's sponsor: the same answer as no track at all.
    if (!manager && track.sponsor_user_id !== actor.userId) throw deny(ONBOARDING_WORDS.notFound, 404, 'ONBOARDING_NOT_FOUND', base);
    if (track.user_id === actor.userId) throw deny(ONBOARDING_WORDS.ownTrack, 403, 'ONBOARDING_OWN', fields);
    if (track.verdict !== null) throw deny(ONBOARDING_WORDS.ended, 409, 'ONBOARDING_ENDED', fields);
    // A member who left (or is a Client again) is ticked by nobody, as every other act on the track refuses them.
    await assertMemberStays(organizationId, track.user_id, fields);
    if (!manager) {
        const standing = await readMemberStanding(organizationId, actor.userId);
        if (standing.isClient || standing.departed) throw deny(ONBOARDING_WORDS.notFound, 404, 'ONBOARDING_NOT_FOUND', base);
    }
    if (typeof input.ticked !== 'boolean') throw deny(ONBOARDING_WORDS.ticked, 400, 'ONBOARDING_INVALID', fields);
    if (!isCaseId(input.itemId)) throw deny(ONBOARDING_WORDS.itemGone, 400, 'ONBOARDING_INVALID', fields);
    const { data: item, error: ie } = await supabase.from('hr_onboarding_checklist_items').select('id, archived_at')
        .eq('organization_id', organizationId).eq('id', input.itemId).maybeSingle();
    if (ie) throw new Error(`tickChecklist: ${ie.code ?? 'item read failed'}`);
    if (!item) throw new SecurityDenial(ONBOARDING_WORDS.itemGone, { auditEvent: 'authz.cross_org.denied', fields: { fn: 'tickChecklist', organizationId, userId: actor.userId } });
    const itemId = String((item as { id: string }).id);
    if ((item as { archived_at: string | null }).archived_at !== null && input.ticked) throw deny(ONBOARDING_WORDS.itemGone, 409, 'ONBOARDING_ITEM_GONE', fields);

    if (input.ticked) {
        const { error } = await supabase.from('hr_onboarding_ticks')
            .insert({ organization_id: organizationId, track_id: track.id, item_id: itemId, ticked_by: actor.userId, ticked_at: new Date().toISOString() });
        if (error && error.code !== '23505') throw new Error(`tickChecklist: ${error.code ?? 'write failed'}`);
    } else {
        const { error } = await supabase.from('hr_onboarding_ticks').delete()
            .eq('organization_id', organizationId).eq('track_id', track.id).eq('item_id', itemId);
        if (error) throw new Error(`tickChecklist: ${error.code ?? 'write failed'}`);
    }
    onboardingChanged(organizationId);
    return { trackId: track.id, itemId, ticked: input.ticked };
}

// ── The sponsor's word ──────────────────────────────────────

/**
 * hr:write_sponsor_word (any session at the map; checked here): the track's own sponsor, and nobody else (not hr:manager),
 * writes their recommendation for the review, kept as typed (an autosave lands mid-sentence, and the box re-reads it), at most
 * SPONSOR_WORD_MAX; a word of only whitespace clears it. Only while the
 * track is open; a sponsor who is a Client or has left, or anyone not this track's sponsor, gets the same answer as no
 * track. Compare-and-set on the sponsor and the open track, so a word never lands under a sponsor changed meanwhile.
 */
export async function writeSponsorWord(organizationId: string, actor: CaseActor, input: { trackId?: unknown; text?: unknown }): Promise<{ trackId: string; written: boolean }> {
    const base = assertActor('writeSponsorWord', organizationId, actor);
    const track = await readTrack('writeSponsorWord', organizationId, input.trackId, base);
    if (track.sponsor_user_id === null || track.sponsor_user_id !== actor.userId) throw deny(ONBOARDING_WORDS.notFound, 404, 'ONBOARDING_NOT_FOUND', base);
    const fields = { ...base, trackId: track.id };
    if (track.user_id === actor.userId) throw deny(ONBOARDING_WORDS.ownTrack, 403, 'ONBOARDING_OWN', fields);
    if (track.verdict !== null) throw deny(ONBOARDING_WORDS.ended, 409, 'ONBOARDING_ENDED', fields);
    const standing = await readMemberStanding(organizationId, actor.userId);
    if (standing.isClient || standing.departed) throw deny(ONBOARDING_WORDS.notFound, 404, 'ONBOARDING_NOT_FOUND', base);
    await assertMemberStays(organizationId, track.user_id, fields);
    if (typeof input.text !== 'string') throw deny(ONBOARDING_WORDS.sponsorWord, 400, 'ONBOARDING_INVALID', fields);
    // As typed: trimming here would strip the space or newline the sponsor paused after, and the re-read would put that into the
    // box under their cursor. The trim decides only an empty word. The bound is on the text kept (059's CHECK, the box's maxLength).
    const text = input.text;
    if (text.length > SPONSOR_WORD_MAX) throw deny(ONBOARDING_WORDS.sponsorWord, 400, 'ONBOARDING_INVALID', fields);
    const written = text.trim().length > 0;
    const { data, error } = await supabase.from('hr_onboarding_tracks')
        .update({ sponsor_word: written ? text : null, sponsor_word_at: written ? new Date().toISOString() : null })
        .eq('organization_id', organizationId).eq('id', track.id).eq('sponsor_user_id', actor.userId).is('verdict', null).select('id');
    if (error) throw new Error(`writeSponsorWord: ${error.code ?? 'write failed'}`);
    if (rowsOf(data).length === 0) throw deny(ONBOARDING_WORDS.changed, 409, 'ONBOARDING_CHANGED', fields);
    onboardingChanged(organizationId);
    return { trackId: track.id, written };
}

// ── The verdicts ──────────────────────────────────────────────────────

export interface VerdictInput { trackId?: unknown; verdict?: unknown; reason?: unknown }
export interface VerdictResult { trackId: string; verdict: ProbationVerdict; endsAt?: string; departure?: 'recorded' | 'owed' }

/**
 * hr:probation_verdict on a started, open track, each with a reason (≤ 500, staff-only):
 *   confirm    the track ends confirmed;
 *   extend     once only: the end moves the org's probation length on (from the later of the old end and now);
 *   part_ways  the track ends parted, then the departure: recorded in the same act when the actor holds
 *              personnel:record_departure, else owed to its holders; a departure act that refuses puts the verdict
 *              back. Never for a member above the actor, whichever verdict. The track ending resolves its "Assign a
 *              sponsor". Member and sponsor told (generic).
 */
export async function probationVerdict(organizationId: string, actor: CaseActor, input: VerdictInput): Promise<VerdictResult> {
    const { track, fields } = await authorizeTrack('probationVerdict', organizationId, actor, input.trackId);
    if (!(PROBATION_VERDICTS as readonly unknown[]).includes(input.verdict)) throw deny(ONBOARDING_WORDS.verdict, 400, 'ONBOARDING_INVALID', fields);
    const verdict = input.verdict as ProbationVerdict;
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length === 0 || reason.length > VERDICT_REASON_MAX) throw deny(ONBOARDING_WORDS.reason, 400, 'ONBOARDING_INVALID', fields);
    if (track.started_at === null) throw deny(ONBOARDING_WORDS.notStarted, 409, 'ONBOARDING_NOT_STARTED', fields);
    await assertBelowActor(organizationId, actor, track.user_id, fields, { peers: true });
    const changed = () => deny(ONBOARDING_WORDS.changed, 409, 'ONBOARDING_CHANGED', fields);
    const stamp = new Date().toISOString();

    if (verdict === 'extend') {
        if (track.extended_at !== null) throw deny(ONBOARDING_WORDS.extendedOnce, 409, 'ONBOARDING_EXTENDED', fields);
        const days = await probationDaysOf(organizationId);
        const from = Math.max(Date.now(), track.ends_at ? Date.parse(track.ends_at) : 0);
        const endsAt = new Date(from + days * DAY_MS).toISOString();
        const { data, error } = await supabase.from('hr_onboarding_tracks')
            .update({ ends_at: endsAt, extended_at: stamp, extended_by: actor.userId, extension_reason: reason })
            .eq('organization_id', organizationId).eq('id', track.id).is('verdict', null).is('extended_at', null).select('id');
        if (error) throw new Error(`probationVerdict: ${error.code ?? 'write failed'}`);
        if (rowsOf(data).length === 0) throw changed();
        // The owed review is decided (a new one is raised when the new end passes).
        await resolveProbationReview(organizationId, track.id, { by: 'user', userId: actor.userId });
        await tellVerdict(organizationId, track);
        onboardingChanged(organizationId);
        return { trackId: track.id, verdict, endsAt };
    }

    const ended = verdict === 'confirm' ? 'confirm' : 'part_ways';
    const { data, error } = await supabase.from('hr_onboarding_tracks')
        .update({ verdict: ended, verdict_by: actor.userId, verdict_at: stamp, verdict_reason: reason })
        .eq('organization_id', organizationId).eq('id', track.id).is('verdict', null).select('id');
    if (error) throw new Error(`probationVerdict: ${error.code ?? 'write failed'}`);
    if (rowsOf(data).length === 0) throw changed();

    let departure: 'recorded' | 'owed' | undefined;
    if (verdict === 'part_ways') {
        try {
            departure = await recordOrOweDeparture(organizationId, track.user_id, { id: actor.userId, permissions: actor.permissions }, reason);
        } catch (err) {
            // The departure act refused (or failed): the verdict goes back, so nothing is left half-decided.
            const { error: back } = await supabase.from('hr_onboarding_tracks')
                .update({ verdict: null, verdict_by: null, verdict_at: null, verdict_reason: null })
                .eq('organization_id', organizationId).eq('id', track.id).eq('verdict', 'part_ways').eq('verdict_at', stamp);
            if (back) log.error('part ways: the verdict could not be put back after the departure refused', { organizationId, trackId: track.id, code: back.code });
            throw err;
        }
    }
    await resolveSponsorNeeded(organizationId, track.id, { by: 'user', userId: actor.userId });
    await resolveProbationReview(organizationId, track.id, { by: 'user', userId: actor.userId });
    await tellVerdict(organizationId, track);
    onboardingChanged(organizationId);
    return { trackId: track.id, verdict, ...(departure ? { departure } : {}) };
}

async function tellVerdict(organizationId: string, track: TrackRow): Promise<void> {
    await tell(organizationId, track.user_id, ONBOARDING_NOTICE_WORDS.verdictToMember, 'me', track.id);
    if (track.sponsor_user_id !== track.user_id) {
        await tell(organizationId, track.sponsor_user_id, ONBOARDING_NOTICE_WORDS.verdictToSponsor, recordLink(track.user_id), track.id);
    }
}
