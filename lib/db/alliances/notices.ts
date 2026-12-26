// =============================================================================
// Every Alliances notice and every resolve, the one module
// =============================================================================
// Every Alliances notice goes through notify() from here: source `alliances`, generic words with a link to the bare
// `alliances` view (the ids ride in metadata until then). No message text, decline line, reading, note, amount or
// partner name in a title, a body or a push: every word is fixed. The actor is never told of their own act; a notice
// never fails the act that caused it (each send and each resolve is best-effort and logged).
//
// THE CROSS-ORG RULE. A notice to the OTHER org's members is built only from that org's own permission holders
// (usersHoldingPermission scoped to that org's id) and written into that org's tenant; every resolve is scoped to the
// org whose rows it closes. Nothing here reads another org's roster for anything but that audience.
//
// The owed types, each written ONLY together with every path that resolves it: alliance_request a request
// waiting on the TARGET org; owed by its alliance:sign holders, subject the request
//                      (org_alliances.id), written in the target's tenant. Resolved there by an accept either way
//                      (respondToAllianceRequest), a decline (requests.ts declineAllianceRequest), the requester
//                      withdrawing it (`system:withdrawn`, withdrawAllianceRequest; v15's cancel is the same path),
//                      expiry (`system:expired`, settleExpiredRequest, the clock's winner) and either org gone
//                      (gone.ts). Also an ask to become allies waiting on a live pair (allyAsk.ts; subject the pair),
//                      owed by the asked org's: resolved by their agreeing (alliances.ts agreeToBecomeAllies) or
//                      declining, the asker withdrawing, any change of standing or an end (settleAskOwed, in both
//                      orgs) and either org gone. alliance_message a diplomatic message waiting on us; one open row
//                      per conversation (subject the conversation id), owed by the claimer, else the diplomacy role's
//                      alliance:view holders, else alliance:manage holders (inbox.ts messageAudience). Resolved by our
//                      reply, the conversation deleted (our last copy of it gone), a hand (inbox.ts: the new holder
//                      owed, every other holder closed), a claimer gone (re-owed to the role, else manage holders) and
//                      either org gone (gone.ts). alliance_terms a term proposed to the RECEIVING org (terms.ts
//                      proposeTerm), owed by its alliance:sign holders, subject the term (alliance_terms.id), written
//                      in the receiving org's tenant. Resolved there by an accept or a decline (the actor), the
//                      proposer withdrawing it (`system:withdrawn`), the acceptor's own proposal of a mutual kind
//                      going in force on its accept (`system:closed`), the alliance ending or leaving Alliance
//                      (terms.ts endAllianceTerms: the actor where it is their org's, else `system:closed`), either
//                      org gone (gone.ts) and a member gone (their own row). Every other type is fyi. The kit ask's
//                      owed `warehouse` row is the grantor's queue's (lib/db/warehouseOwed.ts), not a type here; its
//                      decision tells the asking org (alliance_kit_decided, tellKitDecided).

import { supabase, getSystemRoles, broadcastToOrg } from '../common.js';
import { notify, resolveNotifications } from '../notifications.js';
import { usersHoldingPermission, userHoldsPermission } from '../permissionHolders.js';
import { filterActivelyBanned } from '../bans.js';
import { chunksOf } from '../exactReads.js';
import { log as baseLog } from '../../log.js';
import type { NotificationCategory, NotificationKind, ResolvedBy, RoomGroup } from '../../notificationSpine.js';

const log = baseLog.child({ module: 'db.alliances.notices' });

export const ALLIANCES_SOURCE = 'alliances' as const;
export const ALLIANCES_LINK = 'alliances' as const;

/** The most people one Alliances notice is routed to. */
export const ALLIANCE_NOTIFY_CAP = 500;

/**
 * How each type is sent. `push: false` is bell only. `room`: the type also posts its fixed title and its link in the
 * org's channel for its kind, declaring the permission its list is drawn from (alliance:sign: the request owed to the
 * signers, and the org business the signers hear: answered, standing changed, sharing withdrawn). Only pushed types
 * declare one (notify() refuses a bell-only post).
 */
export const ALLIANCE_NOTICES = {
    alliance_request:           { kind: 'action', category: 'work',         push: true, room: 'alliance:sign' },
    alliance_request_answered:  { kind: 'fyi',    category: 'org_business', push: true, room: 'alliance:sign' },
    alliance_request_nudged:    { kind: 'fyi',    category: 'org_business', push: false },
    alliance_standing_changed:  { kind: 'fyi',    category: 'org_business', push: true, room: 'alliance:sign' },
    alliance_sharing_withdrawn: { kind: 'fyi',    category: 'org_business', push: true, room: 'alliance:sign' },
    alliance_message:           { kind: 'action', category: 'work',         push: false },
    alliance_terms:             { kind: 'action', category: 'work',         push: false },
    alliance_terms_changed:     { kind: 'fyi',    category: 'org_business', push: false },
    alliance_line_changed:      { kind: 'fyi',    category: 'org_business', push: false },
    alliance_guest_seat:        { kind: 'fyi',    category: 'ops_duty',     push: false },
    alliance_reading_due:       { kind: 'fyi',    category: 'org_business', push: false },
    alliance_kit_decided:       { kind: 'fyi',    category: 'org_business', push: false },
    alliance_hull_loan:         { kind: 'fyi',    category: 'org_business', push: false },
    alliance_hull_flyer:        { kind: 'fyi',    category: 'about_me',     push: false },
} as const satisfies Record<string, { kind: NotificationKind; category: NotificationCategory; push: boolean; room?: RoomGroup }>;
export type AllianceNoticeType = keyof typeof ALLIANCE_NOTICES;

/** How a request ended, as its sender hears it. */
export type RequestOutcome = 'accepted' | 'declined' | 'expired';
/** How terms changed, as both orgs' signers hear it (terms.ts). */
export type TermsOutcome = 'accepted' | 'declined' | 'dropped';

/** The words of every type. Fixed: no name, message, line, reading, note or amount ever varies a title or a body. */
export const ALLIANCE_NOTICE_WORDS = {
    alliance_request: { title: 'An alliance request', body: 'Another org has sent your org a request. Open Alliances to answer it.' },
    alliance_request_answered: {
        accepted: { title: 'Your request was accepted', body: "Another org accepted your org's request." },
        declined: { title: 'Your request was declined', body: "Another org declined your org's request." },
        expired: { title: 'Your request expired', body: "Your org's request expired without an answer." },
    },
    alliance_request_nudged: { title: 'A request is still waiting', body: 'Another org is waiting for your answer to its request.' },
    alliance_standing_changed: { title: 'A partner changed your standing', body: 'A partner org has changed or ended its relationship with your org.' },
    alliance_sharing_withdrawn: { title: 'Intel sharing withdrawn', body: 'Intel sharing with a partner org has been withdrawn.' },
    alliance_message: { title: 'A diplomatic message', body: 'Another org has written to your org. Open the inbox to reply.' },
    alliance_terms: { title: 'Terms to answer', body: 'A partner org has proposed terms to your org.' },
    alliance_terms_changed: {
        accepted: { title: 'Terms accepted', body: 'Terms with a partner org were accepted.' },
        declined: { title: 'Terms declined', body: 'Terms with a partner org were declined.' },
        dropped: { title: 'Terms dropped', body: 'Terms with a partner org were dropped.' },
    },
    alliance_line_changed: { title: 'Who we fly with changed', body: 'The line about one of our partners has changed.' },
    alliance_guest_seat: { title: 'A guest took a seat', body: 'A guest from a partner org claimed a seat on your operation.' },
    alliance_reading_due: { title: 'A reading to review', body: "Your org's reading of a partner is due for review." },
    alliance_kit_decided: { title: 'Kit request decided', body: "A partner org has decided your org's kit request." },
    alliance_hull_loan: {
        out: { title: 'A hull lent to your org', body: 'A partner org has lent your org a hull. Open Alliances to name who flies it.' },
        returned: { title: 'A lent hull is back', body: 'A partner org has recorded a hull it lent your org as returned.' },
        lost: { title: 'A lent hull did not come back', body: 'A partner org has recorded a hull it lent your org as not returned.' },
        ended: { title: 'A hull loan has ended', body: 'The partner org that lent your org a hull is no longer linked. The loan has ended.' },
        withdrawn: { title: 'A hull loan has ended', body: 'A partner org has retired a hull it lent your org. The loan has ended.' },
        extended: { title: 'A hull loan was extended', body: 'A partner org has given your org longer with a hull it lent.' },
        overdue: { title: 'A lent hull is overdue', body: 'A hull a partner org lent your org is past its due date.' },
    },
    alliance_hull_flyer: { title: 'You are flying a lent hull', body: 'Your org named you to fly a hull a partner org lent it.' },
} as const;

/** An owed row the system closed (an org gone, a conversation's last copy gone): `system:closed`. */
export const ALLIANCE_CLOSED: ResolvedBy = { by: 'system', reason: 'closed' };
export const ALLIANCE_WITHDRAWN: ResolvedBy = { by: 'system', reason: 'withdrawn' };
export const ALLIANCE_EXPIRED: ResolvedBy = { by: 'system', reason: 'expired' };

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** The member who did it, else the system's `closed` (a path whose actor is not this org's member). */
export const byActor = (actorUserId: number | null | undefined): ResolvedBy =>
    (isId(actorUserId) ? { by: 'user', userId: actorUserId } : ALLIANCE_CLOSED);

interface Send {
    type: AllianceNoticeType;
    title: string;
    body: string;
    sourceId: string;
    metadata: Record<string, unknown>;
    excludeUserIds?: number[];
    /** The record's own deep link where it is not an Alliances page (a guest's seat links the operation). */
    link?: string;
    /** The ids are already the gate's answer (a holder lookup, or a list run through liveNonClientsOf here): live and
     *  never a Client, so send() does not read them again. Only this module and inbox.ts set it. */
    vetted?: true;
}

/**
 * One spine call to `userIds` (deduped) in `organizationId`'s tenant, less anyone gone or on that org's system Client
 * ROLE ID (notify() keeps Clients in a `{ users }` audience, so the filter is here, once). Best-effort: a failure is
 * logged and never thrown. Returns who was told.
 */
export async function sendAllianceNotice(organizationId: string, userIds: readonly number[], s: Send): Promise<number[]> {
    const want = [...new Set(userIds)].filter(isId);
    if (want.length === 0) return [];
    const spec: { kind: NotificationKind; category: NotificationCategory; push: boolean; room?: RoomGroup } = ALLIANCE_NOTICES[s.type];
    try {
        const ids = (s.vetted ? want : await liveNonClientsOf(organizationId, want)).slice(0, ALLIANCE_NOTIFY_CAP);
        if (ids.length === 0) return [];
        const { recipientIds } = await notify({
            organizationId,
            to: { users: ids },
            kind: spec.kind,
            category: spec.category,
            source: ALLIANCES_SOURCE,
            sourceId: s.sourceId,
            type: s.type,
            title: s.title,
            body: s.body,
            link: s.link ?? ALLIANCES_LINK,
            metadata: s.metadata,
            ...(spec.push ? {} : { push: false as const }),
            ...(spec.push && spec.room ? { room: { group: spec.room } } : {}),
            ...(s.excludeUserIds && s.excludeUserIds.length > 0 ? { excludeUserIds: s.excludeUserIds } : {}),
        });
        return recipientIds;
    } catch (err) {
        log.warn('an alliances notice failed', { organizationId, type: s.type, err });
        return [];
    }
}

/** Resolve one subject's open rows of the named owed types in `organizationId` (every inbox at once). Best-effort. */
export async function resolveAllianceOwed(organizationId: string, sourceId: string, types: readonly AllianceNoticeType[], resolvedBy: ResolvedBy): Promise<number> {
    try {
        return await resolveNotifications({ organizationId, source: ALLIANCES_SOURCE, sourceId, resolvedBy, scope: 'group', types });
    } catch (err) {
        log.warn('an alliances resolve failed', { organizationId, sourceId, types, err });
        return 0;
    }
}

// ── Who is told ──────────────────────────────────────────────────────────────

/**
 * Of `ids`, the live members of `organizationId` who are not on its system Client ROLE ID and hold no active ban,
 * ascending. A Client role that cannot be placed, or a failed read (the bans' included), is nobody (fail closed, logged).
 */
export async function liveNonClientsOf(organizationId: string, ids: readonly number[]): Promise<number[]> {
    if (!organizationId) throw new Error('liveNonClientsOf: organizationId is required');
    const want = [...new Set(ids)].filter(isId);
    if (want.length === 0) return [];
    const clientRoleId = (await getSystemRoles(organizationId).catch(() => null))?.client?.id;
    if (!isId(clientRoleId)) {
        log.warn('alliances: the Client role could not be placed; nobody told by name', { organizationId });
        return [];
    }
    const out: number[] = [];
    for (const chunk of chunksOf(want)) {
        const { data, error } = await supabase.from('users').select('id, role_id')
            .eq('organization_id', organizationId).in('id', chunk).is('deleted_at', null)
            .order('id', { ascending: true }).limit(chunk.length);
        if (error) {
            log.warn('alliances: the members to tell could not be read', { organizationId, code: error.code });
            return [];
        }
        for (const u of (data ?? []) as Array<{ id: number; role_id: number | null }>) if (u.role_id !== clientRoleId) out.push(u.id);
    }
    if (out.length === 0) return [];
    let banned: Set<number>;
    try {
        banned = await filterActivelyBanned(organizationId, out);
    } catch {
        log.warn('alliances: who is banned could not be read; nobody told by name', { organizationId });
        return [];
    }
    return out.filter((id) => !banned.has(id)).sort((a, b) => a - b);
}

/** `organizationId`'s alliance:sign holders (the gate's answer: the system Client role out). A failed read is nobody, logged. */
export async function allianceSignHolders(organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('allianceSignHolders: organizationId is required');
    try {
        return (await usersHoldingPermission(organizationId, 'alliance:sign', { cap: ALLIANCE_NOTIFY_CAP, excludeBanned: true })).ids;
    } catch (err) {
        log.warn('alliances: who can sign could not be read; nobody told', { organizationId, err });
        return [];
    }
}

/** `organizationId`'s alliance:manage holders (the gate's answer). A failed read is nobody, logged. */
export async function allianceManageHolders(organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('allianceManageHolders: organizationId is required');
    try {
        return (await usersHoldingPermission(organizationId, 'alliance:manage', { cap: ALLIANCE_NOTIFY_CAP, excludeBanned: true })).ids;
    } catch (err) {
        log.warn('alliances: who manages alliances could not be read; nobody told', { organizationId, err });
        return [];
    }
}

/**
 * Of `to` (members of `organizationId`), those the other org is not withheld from (partners.ts orgWithheldFromMembers, each
 * read as the reader they are), so owed work is never written to a member who cannot open it. A failed sight read is nobody
 * (logged), never a wider audience. Read lazily: partners.ts reads terms.ts, which writes through this file.
 */
async function thoseWhoSee(organizationId: string, otherOrgId: string, to: readonly number[]): Promise<number[]> {
    if (to.length === 0) return [];
    try {
        const { orgWithheldFromMembers } = await import('./reads/partners.js');
        const withheld = await orgWithheldFromMembers(organizationId, otherOrgId, to);
        return to.filter((id) => !withheld.has(id));
    } catch (err) {
        log.warn('alliances: who may see the other org could not be read; owed to nobody', { organizationId, err });
        return [];
    }
}

// ── alliance_request: owed by the target org's signers ───────────────────────

/**
 * A request arrived: owed work (action, work, push; subject the request) to the TARGET org's alliance:sign holders, in the
 * target's tenant, less any the requesting org is withheld from (thoseWhoSee). Nobody there able to sign: no row (logged);
 * the request still waits on their board. Returns how many.
 */
export async function oweRequest(targetOrgId: string, a: { allianceId: string; fromOrgId: string }): Promise<number> {
    const to = await thoseWhoSee(targetOrgId, a.fromOrgId, await allianceSignHolders(targetOrgId));
    if (to.length === 0) {
        log.warn('alliances: nobody in the target org can sign; the request is owed to nobody', { organizationId: targetOrgId, allianceId: a.allianceId });
        return 0;
    }
    const w = ALLIANCE_NOTICE_WORDS.alliance_request;
    const told = await sendAllianceNotice(targetOrgId, to, {
        type: 'alliance_request', title: w.title, body: w.body, sourceId: a.allianceId,
        metadata: { allianceId: a.allianceId }, vetted: true,
    });
    return told.length;
}

/** Every inbox in the target org owed this request clears at once (scoped to the target, whose rows they are). */
export const resolveRequestOwed = (targetOrgId: string, allianceId: string, resolvedBy: ResolvedBy): Promise<number> =>
    resolveAllianceOwed(targetOrgId, allianceId, ['alliance_request'], resolvedBy);

// ── alliance_sharing_withdrawn: both orgs' signers and intel officers (sharing.ts) ─

/** `organizationId`'s intel:manage holders (who run its feeds; the gate's answer). A failed read is nobody, logged. */
async function intelManageHolders(organizationId: string): Promise<number[]> {
    try {
        return (await usersHoldingPermission(organizationId, 'intel:manage', { cap: ALLIANCE_NOTIFY_CAP, excludeBanned: true })).ids;
    } catch (err) {
        log.warn('alliances: who runs intel could not be read; nobody told', { organizationId, err });
        return [];
    }
}

/**
 * Sharing was withdrawn (fyi, org_business, push; subject the alliance): in EACH org's own tenant, its alliance:sign and
 * intel:manage holders (the exchange ends both ways, so both feeds stop), never the member who withdrew it. Fixed words:
 * no scope, no reason, no name. Best-effort. Returns how many were told in each org.
 */
export async function tellSharingWithdrawn(organizationId: string, a: { allianceId: string; partnerOrgId: string; actorUserId: number | null }): Promise<{ ours: number; theirs: number }> {
    if (!organizationId) throw new Error('tellSharingWithdrawn: organizationId is required');
    const w = ALLIANCE_NOTICE_WORDS.alliance_sharing_withdrawn;
    const send = async (org: string, exclude: number[]): Promise<number> => {
        const [signers, officers] = await Promise.all([allianceSignHolders(org), intelManageHolders(org)]);
        return (await sendAllianceNotice(org, [...signers, ...officers], {
            type: 'alliance_sharing_withdrawn', title: w.title, body: w.body, sourceId: a.allianceId,
            metadata: { allianceId: a.allianceId }, vetted: true,
            ...(exclude.length > 0 ? { excludeUserIds: exclude } : {}),
        })).length;
    };
    const ours = await send(organizationId, isId(a.actorUserId) ? [a.actorUserId] : []);
    const theirs = await send(a.partnerOrgId, []);
    return { ours, theirs };
}

/**
 * The partner reclassified or ended our relationship (fyi, org_business, push; subject the alliance; plan "The partner
 * reclassifies or ends"), in the OTHER org's tenant: its alliance:sign holders. Fixed words: no standing, no name, no line.
 */
export async function tellStandingChanged(partnerOrgId: string, a: { allianceId: string }): Promise<number> {
    if (!partnerOrgId) throw new Error('tellStandingChanged: organizationId is required');
    const w = ALLIANCE_NOTICE_WORDS.alliance_standing_changed;
    return (await sendAllianceNotice(partnerOrgId, await allianceSignHolders(partnerOrgId), {
        type: 'alliance_standing_changed', title: w.title, body: w.body, sourceId: a.allianceId,
        metadata: { allianceId: a.allianceId }, vetted: true,
    })).length;
}

/**
 * Our request was answered or expired (fyi, org_business, push; subject the request), in the REQUESTER's tenant: the
 * member who sent it (while live and not a Client; a v15 row has none, "your org") and the requester's sign holders.
 * The decline line is never in it: they read it on the request.
 */
export async function tellRequestAnswered(requesterOrgId: string, a: { allianceId: string; outcome: RequestOutcome; sentByUserId: number | null }): Promise<number> {
    const sender = isId(a.sentByUserId) ? await liveNonClientsOf(requesterOrgId, [a.sentByUserId]).catch(() => [] as number[]) : [];
    const signers = await allianceSignHolders(requesterOrgId);
    const w = ALLIANCE_NOTICE_WORDS.alliance_request_answered[a.outcome];
    const told = await sendAllianceNotice(requesterOrgId, [...sender, ...signers], {
        type: 'alliance_request_answered', title: w.title, body: w.body, sourceId: a.allianceId,
        metadata: { allianceId: a.allianceId, outcome: a.outcome }, vetted: true,
    });
    return told.length;
}

/** The requester nudged (fyi, org_business, bell; subject the request): the target org's sign holders, in its tenant. */
export async function tellRequestNudged(targetOrgId: string, a: { allianceId: string }): Promise<number> {
    const w = ALLIANCE_NOTICE_WORDS.alliance_request_nudged;
    const told = await sendAllianceNotice(targetOrgId, await allianceSignHolders(targetOrgId), {
        type: 'alliance_request_nudged', title: w.title, body: w.body, sourceId: a.allianceId,
        metadata: { allianceId: a.allianceId }, vetted: true,
    });
    return told.length;
}

// ── alliance_terms and alliance_terms_changed: both orgs' signers (terms.ts) ─

/**
 * A term was proposed: owed work (action, work, bell; subject the term) to the RECEIVING org's alliance:sign holders, in
 * that org's tenant, less any the proposing org is withheld from (thoseWhoSee). Nobody there able to sign: no row (logged);
 * the term still waits on their board. Returns how many.
 */
export async function oweTerms(receivingOrgId: string, a: { termId: string; allianceId: string; fromOrgId: string }): Promise<number> {
    const to = await thoseWhoSee(receivingOrgId, a.fromOrgId, await allianceSignHolders(receivingOrgId));
    if (to.length === 0) {
        log.warn('alliances: nobody in the receiving org can sign; the term is owed to nobody', { organizationId: receivingOrgId, termId: a.termId });
        return 0;
    }
    const w = ALLIANCE_NOTICE_WORDS.alliance_terms;
    const told = await sendAllianceNotice(receivingOrgId, to, {
        type: 'alliance_terms', title: w.title, body: w.body, sourceId: a.termId,
        metadata: { termId: a.termId, allianceId: a.allianceId }, vetted: true,
    });
    return told.length;
}

/** Every inbox in the receiving org owed this term clears at once (scoped to that org, whose rows they are). */
export const resolveTermsOwed = (receivingOrgId: string, termId: string, resolvedBy: ResolvedBy): Promise<number> =>
    resolveAllianceOwed(receivingOrgId, termId, ['alliance_terms'], resolvedBy);

/**
 * A term was accepted, declined or dropped (fyi, org_business, bell; subject the term): in EACH org's own tenant, its
 * alliance:sign holders, never the member who did it. Fixed words: no kind, no words of a written term, no name.
 * Best-effort. Returns how many were told in each org.
 */
export async function tellTermsChanged(actingOrgId: string, a: { termId: string; allianceId: string; partnerOrgId: string; outcome: TermsOutcome; actorUserId: number | null }): Promise<{ ours: number; theirs: number }> {
    if (!actingOrgId) throw new Error('tellTermsChanged: organizationId is required');
    const w = ALLIANCE_NOTICE_WORDS.alliance_terms_changed[a.outcome];
    const send = async (org: string, exclude: number[]): Promise<number> => (await sendAllianceNotice(org, await allianceSignHolders(org), {
        type: 'alliance_terms_changed', title: w.title, body: w.body, sourceId: a.termId,
        metadata: { termId: a.termId, allianceId: a.allianceId, outcome: a.outcome }, vetted: true,
        ...(exclude.length > 0 ? { excludeUserIds: exclude } : {}),
    })).length;
    const ours = await send(actingOrgId, isId(a.actorUserId) ? [a.actorUserId] : []);
    const theirs = await send(a.partnerOrgId, []);
    return { ours, theirs };
}

// ── alliance_line_changed: our members, of a line a signer wrote ─

/**
 * The line our members read about a partner changed (fyi, org_business, bell; subject the alliance), in OUR tenant only:
 * our members (user:manage:self holders, the holder default leaving the system Client role out), never the signer who
 * wrote it, never the line, never the partner's org id. Best-effort. Returns how many were told.
 */
export async function tellLineChanged(organizationId: string, a: { allianceId: string; actorUserId: number | null }): Promise<number> {
    if (!organizationId) throw new Error('tellLineChanged: organizationId is required');
    let to: number[];
    try {
        to = (await usersHoldingPermission(organizationId, 'user:manage:self', { cap: ALLIANCE_NOTIFY_CAP, excludeBanned: true })).ids;
    } catch (err) {
        log.warn('alliances: the members to tell of a line could not be read; nobody told', { organizationId, err });
        return 0;
    }
    const w = ALLIANCE_NOTICE_WORDS.alliance_line_changed;
    const told = await sendAllianceNotice(organizationId, to, {
        type: 'alliance_line_changed', title: w.title, body: w.body, sourceId: a.allianceId,
        metadata: { allianceId: a.allianceId }, vetted: true,
        ...(isId(a.actorUserId) ? { excludeUserIds: [a.actorUserId] } : {}),
    });
    return told.length;
}

// ── alliance_message: owed by whoever answers the inbox (inbox.ts decides who) ─

/**
 * A message is owed work (action, work, bell; subject the conversation) to `to`, in `organizationId`'s tenant: the
 * audience inbox.ts messageAudience decided (already the gate's answer). One open row per conversation is inbox.ts's
 * check. Returns who was told.
 */
export async function oweMessage(organizationId: string, conversationId: string, to: readonly number[]): Promise<number[]> {
    const w = ALLIANCE_NOTICE_WORDS.alliance_message;
    return sendAllianceNotice(organizationId, to, {
        type: 'alliance_message', title: w.title, body: w.body, sourceId: conversationId,
        metadata: { conversationId }, vetted: true,
    });
}

/** The message rows owed on these conversations in `organizationId` clear for every inbox at once. */
export async function resolveMessageOwed(organizationId: string, conversationIds: readonly string[], resolvedBy: ResolvedBy): Promise<number> {
    let n = 0;
    for (const id of [...new Set(conversationIds)]) n += await resolveAllianceOwed(organizationId, id, ['alliance_message'], resolvedBy);
    return n;
}

/** One member's own open row of one owed type on one subject closes; everyone else owed it keeps theirs (gone.ts). Best-effort. */
export async function resolveAllianceOwedFor(organizationId: string, userId: number, sourceId: string, type: AllianceNoticeType, resolvedBy: ResolvedBy): Promise<number> {
    try {
        return await resolveNotifications({ organizationId, source: ALLIANCES_SOURCE, sourceId, resolvedBy, scope: 'self', userId, types: [type] });
    } catch (err) {
        log.warn('an alliances resolve for one member failed', { organizationId, sourceId, type, err });
        return 0;
    }
}

// ── alliance_reading_due: the clock's winner only (clock.ts) ─────────────────

/**
 * A reading's review date arrived (fyi, org_business, bell; subject the reading): whoever set it, while live, off the
 * Client role and still able to change it (alliance:manage), else the alliance:manage holders. Never the reading, never
 * the partner's name or org id (the partner may be withheld from a manager). Returns how many were told.
 */
export async function tellReadingDue(organizationId: string, a: { readingId: string; setByUserId: number | null }): Promise<number> {
    if (!organizationId) throw new Error('tellReadingDue: organizationId is required');
    let to: number[] = [];
    if (isId(a.setByUserId)) {
        const setter = await liveNonClientsOf(organizationId, [a.setByUserId]).catch(() => [] as number[]);
        if (setter.length > 0 && await userHoldsPermission(organizationId, a.setByUserId, 'alliance:manage', { excludeBanned: true }).catch(() => false)) to = setter;
    }
    if (to.length === 0) to = await allianceManageHolders(organizationId);
    const w = ALLIANCE_NOTICE_WORDS.alliance_reading_due;
    const told = await sendAllianceNotice(organizationId, to, {
        type: 'alliance_reading_due', title: w.title, body: w.body, sourceId: a.readingId,
        metadata: { readingId: a.readingId }, vetted: true,
    });
    return told.length;
}

// ── alliance_kit_decided: the asking org's managers, of the grantor's decision ─

/** How a kit ask was decided in the granting org's queue (api/actions/warehouse.ts). */
export type KitOutcome = 'approved' | 'denied' | 'fulfilled';

/**
 * The granting org decided our org's kit ask (fyi, org_business, bell; subject the ask): in the ASKING org's own tenant,
 * its alliance:manage holders (the gate's answer: live, off the Client role, no ban), never a member id the ask does not
 * carry. Fixed words: no item, quantity, reason or name, and never the grantor's org id (it may be withheld from a
 * manager). Best-effort. Returns how many were told.
 */
export async function tellKitDecided(askingOrgId: string, a: { requestId: string; outcome: KitOutcome }): Promise<number> {
    if (!askingOrgId) throw new Error('tellKitDecided: organizationId is required');
    const w = ALLIANCE_NOTICE_WORDS.alliance_kit_decided;
    const told = await sendAllianceNotice(askingOrgId, await allianceManageHolders(askingOrgId), {
        type: 'alliance_kit_decided', title: w.title, body: w.body, sourceId: a.requestId,
        metadata: { requestId: a.requestId, outcome: a.outcome }, vetted: true,
    });
    return told.length;
}

// ── alliance_guest_seat: a guest took a seat on our operation (lib/db/opGuests.ts tellGuestSeatTaken) ──────

/**
 * A member of a partner org took a seat on an operation we host (fyi, ops_duty, bell; subject the operation): the
 * operation's owner and its run staff (its live RUN deputies), in OUR tenant, live and off the Client role, never the
 * actor. Fixed words, no name, seat or org; the operation's own deep link. Returns how many were told.
 */
export async function tellGuestSeat(hostOrgId: string, a: { operationId: string; to: readonly number[]; actorUserId: number | null; link: string }): Promise<number> {
    if (!hostOrgId) throw new Error('tellGuestSeat: organizationId is required');
    const w = ALLIANCE_NOTICE_WORDS.alliance_guest_seat;
    const told = await sendAllianceNotice(hostOrgId, a.to, {
        type: 'alliance_guest_seat', title: w.title, body: w.body, sourceId: a.operationId,
        metadata: { operationId: a.operationId }, link: a.link,
        ...(isId(a.actorUserId) ? { excludeUserIds: [a.actorUserId] } : {}),
    });
    return told.length;
}

// ── alliance_hull_loan: a hull lent to a partner org (Fleet's hook, fleetNotices.ts tellPartnerLoan) ──

/** What happened to a loan, as the borrowing org hears it: `lost` a return recorded as not back (`did_not`), `ended` the
 *  lending org leaving the platform (fleetGone.ts fleetOrgGone, before the cascade takes the loan), `withdrawn` the hull
 *  retired while out (fleetLoans.ts endLoanBeforeRemoval). */
export type PartnerLoanNotice = 'out' | 'returned' | 'lost' | 'extended' | 'overdue' | 'ended' | 'withdrawn';

const LOAN_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A hull `lenderOrgId` lent to a partner org went out, came back or did not, was extended, fell due or ended with its
 * lender (fyi, org_business, bell; subject the loan): generic rows in the BORROWING org's own tenant, to its
 * alliance:manage holders and to the flyer they named, each live, off that org's system Client ROLE ID and unbanned (the
 * cross-org rule). The holders' copy opens Alliances; the flyer's own copy opens their Hangar (most flyers cannot open
 * Alliances), and a flyer who is also a holder has the holders' copy alone. The loan is read in the lender's org; one with
 * no partner borrower tells nobody. Fixed words: no hull name, model, owner, note, date or org name, and never the lender's
 * org id (it may be withheld from a manager): the opaque loan id rides in the metadata. Signals the borrowing org id-only
 * (`alliance_update`, `terms`). Best-effort: never throws. Returns how many were told.
 */
export async function tellPartnerLoan(lenderOrgId: string, loanId: string, kind: PartnerLoanNotice): Promise<number> {
    if (!lenderOrgId) throw new Error('tellPartnerLoan: organizationId is required');
    try {
        if (!LOAN_ID_RE.test(loanId)) return 0;
        const { data, error } = await supabase.from('fleet_loans').select('id, borrower_org_id, borrower_guest_user_id')
            .eq('organization_id', lenderOrgId).eq('id', loanId).maybeSingle();
        if (error) throw error;
        const loan = data as { id: string; borrower_org_id: string | null; borrower_guest_user_id: number | null } | null;
        if (!loan || !loan.borrower_org_id || loan.borrower_org_id === lenderOrgId) return 0;
        const partner = loan.borrower_org_id;
        const managers = await allianceManageHolders(partner);
        const flyer = isId(loan.borrower_guest_user_id) && !managers.includes(loan.borrower_guest_user_id)
            ? await liveNonClientsOf(partner, [loan.borrower_guest_user_id]) : [];
        const w = ALLIANCE_NOTICE_WORDS.alliance_hull_loan[kind];
        const send: Send = { type: 'alliance_hull_loan', title: w.title, body: w.body, sourceId: loan.id, metadata: { loanId: loan.id, kind }, vetted: true };
        const told = [
            ...await sendAllianceNotice(partner, managers, send),
            ...await sendAllianceNotice(partner, flyer, { ...send, link: FLYER_HANGAR_LINK }),
        ];
        void broadcastToOrg(partner, 'alliance_update', { kind: 'terms' });
        return told.length;
    } catch (err) {
        log.warn('alliances: a partner was not told of a hull loan', { organizationId: lenderOrgId, kind, err });
        return 0;
    }
}

/**
 * The flyer's bell opens their own Hangar, whose "Lent to you" lists the hull (never Alliances, which most flyers cannot
 * open).
 */
export const FLYER_HANGAR_LINK = '?view=fleet&page=hangar';

/**
 * Our alliance officer named `flyerId` to fly a hull a partner lent our org (fyi, about_me, bell; subject the loan): the
 * flyer alone, in our own tenant, live and off the Client role, never the officer who named themself. Fixed words.
 */
export async function tellFlyerNamed(organizationId: string, a: { loanId: string; flyerId: number; actorUserId: number | null }): Promise<number> {
    if (!organizationId) throw new Error('tellFlyerNamed: organizationId is required');
    if (a.actorUserId === a.flyerId) return 0;
    const w = ALLIANCE_NOTICE_WORDS.alliance_hull_flyer;
    const told = await sendAllianceNotice(organizationId, [a.flyerId], {
        type: 'alliance_hull_flyer', title: w.title, body: w.body, sourceId: a.loanId, metadata: { loanId: a.loanId }, link: FLYER_HANGAR_LINK,
    });
    return told.length;
}
