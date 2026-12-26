// THE KEY a filing names (`support:file_report`'s `frameKey`) is claimed only when, in this order: it is a picture key of THIS
// org and of THIS member (`org/{org}/support/{member}-{uuid}.webp`, lib/storage.ts parseFrameKey: the server wrote the name
// when the object went in, and the browser holds no storage write); the report keeps its screen line (a picture is shown only
// to a triage holder who can open its screen, so a picture with no screen could never be judged); no report holds it already;
// the object is in storage; the org's pictures are within FRAME_ORG_CAP_BYTES; and the reporter's REACH is read whole (below).
// Anything else files the report WITHOUT the picture and says why in FRAME_WORDS: a full cap never refuses a report. Another
// org's or another member's key is one "couldn't be found" (no oracle) and one audit record, ids only.
//
// THE REACH is the reporter's at the claim, server-derived only: their RESOLVED permissions as the dispatcher hands them
// (office grants included), their clearance as it reads (the 12-month lapse applied) and their limiting markers, both read
// from the database by getActorClearance in its strict form, so a failed read records nothing rather than less. The markers
// are the other half of the app's clearance model (an operation's caveats, a marked wiki page), so the clearance the owner
// named takes them in. Never from the payload: no handler reads a reach field.
//
// THE READ (`support_report`): a 15-minute signed URL to the reporter, always; to a triage holder only when ALL THREE layers
// pass (triagerFrameRule), and never to a Client as a triager (by the system Client ROLE ID, again here):
//   - THE SCREEN RULE (triagerScreenRule): they can open the screen it was taken on, judged here on the server through
//     navManifest (lib/viewGates.ts canOpenView: the view's permission and its module, the org's switches as read, a failed
//     switch read counting as every module off). A screen every member opens shows each member their own, so opening it
//     proves nothing about what the reporter's showed: its picture is the reporter's alone. That is a screen whose gate a
//     member holding NO permission passes, every module on (Home, Service requests, Help; Finances, the Q-Record, the
//     Logistics hub: each shows a member their own and more by their permissions), one no nav item names (Search, My record,
//     any key no build knows), the Admin console, whose home opens with any one console page (Member reports is one, on
//     support:triage) while the report does not say which page it showed, and a member's record, which opens under the
//     roster's gate while what it shows (notes, conduct, clearance, the training record) follows finer permissions.
//   - THE REACH RULE: they hold every permission the reporter held (permissionSatisfied, so an implying permission passes;
//     a retired one gates nothing and asks nothing), at least the reporter's clearance (the numeric level as the clearance
//     gates compare it, none on both sides equal) and every marker the reporter held; their clearance and markers read
//     live on the server. A picture with no recorded reach is withheld from every triager. A reporter who left is judged
//     by the recorded reach, unchanged.
//   - THE SCREEN'S REACH CLASS (screenReachAdmits, lib/support/screenReach.ts SCREEN_REACH): some content reaches a member by
//     a RELATION to a record (an operation's owner or deputy, a restricted unit's member or lead), which the reach rule cannot
//     see. A uniform screen passes; a relational one only for a holder of its full-view permission; a page of ONE record
//     whose class is a relation (an operation's, a unit's, a wiki page's, a hull's, an event's, a listing's, a course's) only by the
//     relation the filing recorded for that record, which
//     the triager must match now (./frameRelation.ts, asked last: it reads the record); a reporter-only screen, and any key
//     the map does not name, never (fail closed).
// Otherwise the words say why and no URL is sent. The lanes carry no picture at all: only whether this triager is shown it
// (`hasFrame`, for the escalate tick), and the escalation sends a picture (`frame_sent`) only where its triager is shown it:
// the same rule, triagerFrameRule.
import { supabase, getOrgFeatures, isGovernmentEnabled, isClientCaller } from '../common.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { isRetiredPermission } from '../../retiredPermissions.js';
import { canOpenView, type ViewGateContext } from '../../viewGates.js';
import { ALWAYS, itemForView } from '../../navManifest.js';
import { FRAME_ORG_CAP_BYTES, getOrgFrameBytes, parseFrameKey, signOrgMediaUrl, statOrgFrame } from '../../storage.js';
import { FRAME_URL_TTL_SECONDS, FRAME_WORDS, type ReportFrameView } from '../../support/frames.js';
import { relationKindOf, screenReachOf, type ScreenReach } from '../../support/screenReach.js';
import { getActorClearance, normalizeClassificationLevel } from '../actorClearance.js';
import { frameRelationRule, relationOf, relationWithheldOnRecord, snapshotRelation, type FrameRelation } from './frameRelation.js';
import { securityAudit } from '../../audit.js';
import { log as baseLog } from '../../log.js';

const log = baseLog.child({ module: 'support-frames' });

export interface FrameViewer { id: number; roleId?: number | null; permissions?: string[] }

/**
 * The reporter's reach as the claim records it (`support_reports.frame_reach`), and on a screen whose class is a relation the
 * reporter's relation to its one record (./frameRelation.ts), when it could be read.
 */
export interface FrameReach { permissions: string[]; clearance: number; markers: number[]; relation?: FrameRelation }

/** A triager's reach, live: their resolved permissions, and their clearance and markers read on the server. */
export interface TriagerReach { permissions: readonly string[]; clearance: number; markers: ReadonlySet<number> }

/** Every module off: a switch read that failed opens nothing a module owns. */
const ALL_OFF: ViewGateContext['features'] = new Proxy({}, { get: () => ({ enabled: false, client_visible: false }) });

/** Every module on: the question is what the GATE asks of the member, never what the org has switched on. */
const ALL_ON: ViewGateContext['features'] = new Proxy({}, { get: () => ({ enabled: true, client_visible: true }) });

/** A member who holds no permission at all, every module and Government on, not a Client. */
const NO_PERMISSION_MEMBER: ViewGateContext = { hasPermission: () => false, isClient: false, features: ALL_ON, governmentsEnabled: true };

/**
 * Screens a triager opens by a permission that says nothing of what the reporter's showed: the Admin console, whose home
 * opens with any one console page (Member reports is one, on support:triage), while the report does not name the page; and a
 * member's record, which opens under the roster's gate while its content follows finer permissions the gate cannot see.
 */
const SHOWN_BY_FINER_PERMISSIONS: ReadonlySet<string> = new Set(['admin', 'member-record']);

/**
 * A screen every member opens, each seeing their own, or one no nav item names: its picture is the reporter's alone. "Every
 * member" is a member holding no permission, every module on: an ALWAYS gate, and a gate such as Finances' (finance:view or
 * not a Client) that a triager, never a Client, always passes.
 */
export function screenIsEachMembersOwn(screen: string): boolean {
    const item = itemForView(screen);
    if (item === null || item.gate === ALWAYS || SHOWN_BY_FINER_PERMISSIONS.has(screen)) return true;
    return canOpenView(screen, NO_PERMISSION_MEMBER);
}

/**
 * The screen rule for one triager (never a Client: each caller admits only a triage holder off the role id): whether they can
 * open the screen a picture was taken on. The org's switches are read once, at the first screen that needs them. One of the
 * two layers of triagerFrameRule; never asked alone for a decision.
 */
export function triagerScreenRule(organizationId: string, viewer: FrameViewer): (screen: string | null) => Promise<boolean> {
    let ctx: Promise<ViewGateContext> | null = null;
    return async (screen) => {
        if (screen === null || screen === '' || screenIsEachMembersOwn(screen)) return false;
        ctx ??= (async (): Promise<ViewGateContext> => ({
            hasPermission: (perm) => permissionSatisfied(viewer.permissions, perm),
            isClient: false,
            features: ((await getOrgFeatures(organizationId)) as ViewGateContext['features']) ?? ALL_OFF,
            governmentsEnabled: await isGovernmentEnabled(organizationId),
        }))();
        return canOpenView(screen, await ctx);
    };
}

/** The reporter's reach at the claim (the file comment). Strict: a failed read throws, so less than was held is never recorded. */
export async function snapshotReach(organizationId: string, reporter: FrameViewer): Promise<FrameReach> {
    const held = await getActorClearance(reporter.id, organizationId, { strict: true });
    if (!held) throw new Error('snapshotReach: the reporter is not of this org');
    const permissions = [...new Set((reporter.permissions ?? []).filter((p): p is string => typeof p === 'string' && p !== ''))].sort();
    return { permissions, clearance: held.level, markers: [...held.markerIds].sort((a, b) => a - b) };
}

const isSafeId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** A recorded reach off the row, or null when there is none or it does not fit (a picture with no readable reach is withheld). */
export function reachOf(v: unknown): FrameReach | null {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
    const r = v as Record<string, unknown>;
    if (!Array.isArray(r.permissions) || !r.permissions.every((p) => typeof p === 'string')) return null;
    if (typeof r.clearance !== 'number' || !Number.isFinite(r.clearance) || r.clearance < 0) return null;
    if (!Array.isArray(r.markers) || !r.markers.every(isSafeId)) return null;
    return { permissions: r.permissions as string[], clearance: r.clearance, markers: r.markers as number[] };
}

/**
 * THE REACH RULE: the triager holds every permission the reporter held, at least their clearance and every limiting marker
 * they held. No recorded reach, or a triager whose clearance could not be read, passes nothing (fail closed).
 */
export function reachCovers(recorded: FrameReach | null, triager: TriagerReach | null): boolean {
    if (recorded === null || triager === null) return false;
    // Through the implication ladder, as every gate reads a permission; a retired one gates nothing, so it asks nothing.
    if (!recorded.permissions.every((p) => isRetiredPermission(p) || permissionSatisfied(triager.permissions, p))) return false;
    // As the clearance gates compare (assertCanReclassify on getActorClearance): the numeric level as it reads, none is 0.
    if (normalizeClassificationLevel(recorded.clearance) > triager.clearance) return false;
    return recorded.markers.every((m) => triager.markers.has(m));
}

/**
 * A triager's live reach: the dispatcher's resolved permissions, the clearance and markers read now (strict). Null when they
 * are not of this org; FAILED when a read failed or the marker set is too long to read whole: the server could not tell.
 */
async function liveReachOf(organizationId: string, viewer: FrameViewer): Promise<TriagerReach | null | 'failed'> {
    try {
        const held = await getActorClearance(viewer.id, organizationId, { strict: true });
        return held ? { permissions: viewer.permissions ?? [], clearance: held.level, markers: held.markerIds } : null;
    } catch (err) {
        log.warn("a triager's clearance could not be read: the picture can't be shown now", { organizationId, err });
        return 'failed';
    }
}

/**
 * THE SCREEN'S REACH CLASS (lib/support/screenReach.ts): a uniform screen passes; a relational one only for a holder of its
 * full-view permission (permissionSatisfied); a reporter-only screen, and any key the map does not name, never. A relation
 * class is never passed here: the recorded relation decides it (./frameRelation.ts frameRelationRule).
 */
export function screenReachAdmits(reach: ScreenReach, viewer: FrameViewer): boolean {
    if (reach === 'uniform') return true;
    if (reach === 'reporterOnly' || !('fullView' in reach)) return false;
    return permissionSatisfied(viewer.permissions, reach.fullView);
}

/** Why a triager is or is not shown a picture. `unknown`: their clearance or markers could not be read, so nobody can tell. */
export type FrameVerdict = 'shown' | 'screen' | 'ownScreen' | 'reach' | 'relation' | 'unknown';

/**
 * THE TRIAGER'S RULE, all three layers (the file comment): the screen rule, then the reach rule, then the screen's reach
 * class. The detail, the lanes' `hasFrame` and the escalation's `frame_sent` all ask it. The recorded reach, the class and
 * whether a relation was recorded need no read and are asked before the live one, so a withheld answer they decide is a fact;
 * a failed live read is `unknown`, never "only the reporter". The org's switches and the triager's clearance are each read
 * once, and only when a picture gets that far; a recorded relation's record is read last, once a record (frameRelationRule).
 */
export function triagerFrameRule(organizationId: string, viewer: FrameViewer): (f: { screen: string | null; reach: unknown }) => Promise<FrameVerdict> {
    const opens = triagerScreenRule(organizationId, viewer);
    const relations = frameRelationRule(organizationId, viewer);
    let live: Promise<TriagerReach | null | 'failed'> | null = null;
    return async (f) => {
        if (!(await opens(f.screen)) || f.screen === null) return f.screen && screenIsEachMembersOwn(f.screen) ? 'ownScreen' : 'screen';
        const recorded = reachOf(f.reach);
        if (recorded === null) return 'reach';
        const kind = relationKindOf(f.screen);
        if (kind === null) {
            if (!screenReachAdmits(screenReachOf(f.screen), viewer)) return 'relation';
        } else {
            const rel = relationOf(f.reach, kind);
            if (rel === null || relationWithheldOnRecord(organizationId, rel)) return 'relation';
        }
        live ??= liveReachOf(organizationId, viewer);
        const held = await live;
        if (held === 'failed') return 'unknown';
        if (held === null || !reachCovers(recorded, held)) return 'reach';
        return kind === null ? 'shown' : relations(kind, f.reach, held);
    };
}

/** Why a triager is or is not sent a report's clicks and console lines (the envelope's two lines a screen's words reach). */
export type EnvelopeVerdict = 'shown' | 'reach' | 'unknown';

/**
 * THE ENVELOPE'S RULE: a report's clicks and console lines carry words off the reporter's screen (a control's name, an error
 * naming a record), so a triager is sent them only when THE REACH RULE covers the reporter's reach recorded at filing
 * (`frame_reach`, written on every filing whose clicks or console hold a line, with or without a picture: file.ts): every
 * permission they held, at least their clearance and every marker they held, read live and strict. No recorded reach (a
 * report filed before 16.0.6, or one whose reach could not be read at filing) passes nothing (fail closed); a failed live
 * read is `unknown`. The live read is made once per rule, and only when a line is there to judge.
 */
export function triagerEnvelopeRule(organizationId: string, viewer: FrameViewer): (reach: unknown) => Promise<EnvelopeVerdict> {
    let live: Promise<TriagerReach | null | 'failed'> | null = null;
    return async (reach) => {
        const recorded = reachOf(reach);
        if (recorded === null) return 'reach';
        live ??= liveReachOf(organizationId, viewer);
        const held = await live;
        if (held === 'failed') return 'unknown';
        return held !== null && reachCovers(recorded, held) ? 'shown' : 'reach';
    };
}

/** Whether this triager is shown one picture (triagerFrameRule, once). */
export async function triagerSeesFrame(organizationId: string, viewer: FrameViewer, f: { screen: string | null; reach: unknown }): Promise<boolean> {
    return (await triagerFrameRule(organizationId, viewer)(f)) === 'shown';
}

const WITHHELD_WORDS: Record<Exclude<FrameVerdict, 'shown' | 'unknown'>, string> = {
    screen: FRAME_WORDS.withheld,
    ownScreen: FRAME_WORDS.ownScreen,
    reach: FRAME_WORDS.reach,
    relation: FRAME_WORDS.reach,
};

export interface StoredFrame { framePath: string | null; frameDeletedAt: string | null; screen: string | null; reach: unknown }

/** The picture as this reader may see it (see the file comment), or null when the report never had one. */
export async function frameForReader(organizationId: string, viewer: FrameViewer, readAs: 'reporter' | 'triage', f: StoredFrame): Promise<ReportFrameView | null> {
    if (!organizationId) throw new Error('frameForReader: organizationId is required');
    if (f.framePath === null) return f.frameDeletedAt !== null ? { state: 'gone', words: FRAME_WORDS.gone } : null;
    if (readAs === 'triage') {
        if (await isClientCaller(organizationId, viewer)) return { state: 'withheld', words: FRAME_WORDS.withheld };
        const verdict = await triagerFrameRule(organizationId, viewer)({ screen: f.screen, reach: f.reach });
        // A clearance read that failed is "could not tell": the picture can't be shown now, never "only the reporter".
        if (verdict === 'unknown') return { state: 'unavailable', words: FRAME_WORDS.unavailable };
        if (verdict !== 'shown') return { state: 'withheld', words: WITHHELD_WORDS[verdict] };
    }
    // signOrgMediaUrl signs only inside this org's own prefix: a path of another org's reads as unavailable, never signed.
    const url = await signOrgMediaUrl(organizationId, f.framePath, FRAME_URL_TTL_SECONDS);
    return url ? { state: 'shown', url } : { state: 'unavailable', words: FRAME_WORDS.unavailable };
}

export type FrameClaim = { ok: true; path: string; bytes: number; reach: FrameReach } | { ok: false; words: string };

/**
 * The frame key a filing named, claimed or refused in words (the file comment's order). Null when none was named. Never throws.
 * `record` is the filing's `frameRecord`, the id of the one record on a relation screen: the reporter's relation to it is
 * recorded with the reach (./frameRelation.ts snapshotRelation), or nothing when it is not this org's, not theirs to read
 * whole, or the read failed; the picture goes either way. `drawn` is the filing's `frameDrawn`, the relation that page was
 * drawn with, which only ever makes the recorded relation stricter.
 */
export async function claimFrameKey(organizationId: string, filer: FrameViewer, raw: unknown, screen: string | null, record?: unknown, drawn?: unknown): Promise<FrameClaim | null> {
    if (raw === undefined || raw === null || raw === '') return null;
    const parsed = parseFrameKey(organizationId, raw);
    if (!parsed || parsed.uploaderId !== filer.id) {
        securityAudit({ event: 'authz.support_frame.denied', outcome: 'denied', organizationId, actorUserId: filer.id, action: 'support:file_report' });
        return { ok: false, words: FRAME_WORDS.notFound };
    }
    const key = raw as string;
    if (screen === null) return { ok: false, words: FRAME_WORDS.noScreen };
    try {
        const held = await supabase.from('support_reports').select('id').eq('organization_id', organizationId).eq('frame_path', key).limit(1);
        if (held.error) throw new Error(`the claim read (${held.error.code ?? 'error'})`);
        if (((held.data ?? []) as unknown[]).length > 0) return { ok: false, words: FRAME_WORDS.alreadySent };
        const stat = await statOrgFrame(organizationId, key);
        if (!stat) return { ok: false, words: FRAME_WORDS.notFound };
        if (await getOrgFrameBytes(organizationId) > FRAME_ORG_CAP_BYTES) return { ok: false, words: FRAME_WORDS.capFull };
        const reach = await snapshotReach(organizationId, filer);
        const relation = await snapshotRelation(organizationId, screen, { id: filer.id, roleId: filer.roleId ?? null, permissions: reach.permissions, clearance: reach.clearance, markers: reach.markers }, record, drawn);
        return { ok: true, path: key, bytes: stat.size, reach: relation ? { ...reach, relation } : reach };
    } catch (err) {
        log.warn('a picture could not be checked; the report goes without it', { organizationId, err });
        return { ok: false, words: FRAME_WORDS.unchecked };
    }
}
