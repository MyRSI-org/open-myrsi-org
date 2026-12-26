// Filing a report or an ask (support:file_report, support:file_ask). Any member, a Client included: user:manage:self at
// the dispatcher, and every rule below is the server's own.
//
// THE RULES, in the order they run, each refusing with nothing left written:
//   1. The words: not blank, at most 2,000; an ask's "what do you do today instead" at most 1,000.
//   2. Five an hour per member, by the member's rows in the database. Read before anything is written, and again once
//      the row is in: filings sent at the same moment cannot see each other before their inserts, so a row that is not
//      among the member's first five of the hour by (created_at, id) is taken back (its events cascade) and refused in
//      the same words. Five holds under a burst, with no lock.
//   3. The screen: a view the app has; for a Client, a view a Client can open. The Client is told by the system Client
//      ROLE ID; a Client role that cannot be placed is treated as a Client, and its refusal says why.
//   4. The envelope: rebuilt from its allowlist and scrubbed again (lib/support/envelope.ts). The instant and the role line
//      (role, clearance, duty) are the server's record, written only where the sheet sent that line unstruck. A struck line is
//      null and named. The fingerprint is computed from the envelope as stored.
//   5. The same thing inside 60 s (isSameThing: the same member, kind and fingerprint, and where the fingerprint cannot tell
//      two things apart, the same words) adds a witness to that report instead of a second row: its count, its blocking and
//      credit set where the second filing set them, and a `witnessed` event carrying the second words where they differ.
//      Read before the insert and again after it, so filings sent at the same moment end as one row and its witnesses.
// The row is built from named fields only (no spread of the payload), so state, lane, origin, a thread, a merge, a frame or another member's id cannot be sent in. A bug's `frameKey` is claimed by
// ./frames.ts claimFrameKey (this org's and this member's key, the screen line kept, held by no report, in storage, the org within its picture cap, the reporter's reach read whole) and written as
// frame_path, frame_bytes and frame_reach (051: the filer's resolved permissions as the dispatcher hands them, their clearance and markers from the database, never a payload field); else the report
// files WITHOUT it and the result says why (`frameWords`). A report whose clicks or console hold a line records the same reach in frame_reach with or without a picture (those lines reach a triager
// only under the reach rule, frames.ts triagerEnvelopeRule). On a page of one record whose screen class is a relation, `frameRecord` names that record's id and nothing more, and `frameDrawn` the
// relation its page was drawn with (only ever narrowing): frames.ts records the reporter's relation to it (./frameRelation.ts) or nothing. A witness takes no picture. A key two filings claim at the
// same moment is held by one (046's UNIQUE frame_path): the other files without it. A new report (never a witness) is owed to the org's triage holders (./notices.ts oweReport); no realtime event of
// its own.
//
// The two writes of each path (the row and its event) are not one transaction: an event that fails takes its row (or its
// count) back and the filing fails, so neither stands alone.
import { supabase, placedClientRoleId, getOrgFeatures, isGovernmentEnabled } from '../common.js';
import { BadRequest } from '../../../api/actions/badRequest.js';
import { SecurityDenial, RenderableDenial } from '../../errors.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { canOpenView, type ViewGateContext } from '../../viewGates.js';
import { CLIENT_EXTRA_VIEWS, NON_PLACE_LABELS, clientItemForView, itemForView, marketplaceOnForViewer } from '../../navManifest.js';
import { HELP_ANSWER_ENTRIES } from '../../help/answerIds.js';
import { SUPPORT_ENVELOPE_MAX_BYTES, SUPPORT_WORDS_MAX, SUPPORT_WHAT_INSTEAD_MAX, type SupportLane } from '../../support/vocabulary.js';
import {
    envelopeStoredBytes, envelopeTimeZone, isEnvelopeView, pickEnvelope, type SupportEnvelope, type SupportEnvelopeLine,
} from '../../support/envelope.js';
import { consoleSignature, supportFingerprint } from '../../support/fingerprint.js';
import { log as baseLog } from '../../log.js';
import { lapseClearanceRows } from '../clearanceLapse.js';
import { marketplaceLiveWorkOf } from '../marketplace/liveWork.js';
import { oweReport } from './notices.js';
import { claimFrameKey, snapshotReach, type FrameReach } from './frames.js';
import { FRAME_WORDS } from '../../support/frames.js';

const log = baseLog.child({ module: 'support-file' });

export type FilingKind = 'bug' | 'ask';

/** Reports a member may file in an hour. */
export const SUPPORT_FILINGS_PER_HOUR = 5;
/** The double press: the same thing inside this many ms adds a witness. */
export const SUPPORT_WITNESS_WINDOW_MS = 60_000;
const HOUR_MS = 3_600_000;

export const SUPPORT_FILE_WORDS = {
    bugBlank: 'Say what went wrong first.',
    askBlank: 'Say what you would like first.',
    tooLong: 'Keep it to 2,000 characters.',
    insteadTooLong: 'Keep what you do today to 1,000 characters.',
    unknownScreen: "That isn't a screen in the app.",
    clientScreen: 'You can only report from a screen you can open.',
    clientRoleUnplaced: "Nothing was sent: this org's Client role couldn't be identified.",
} as const;

/** The sixth in an hour, in words: when the oldest of the five ages out. */
export function filingLimitWords(minutes: number): string {
    const m = Math.max(1, Math.ceil(minutes));
    return `You've sent five reports in the last hour. You can send another in ${m} minute${m === 1 ? '' : 's'}.`;
}

export interface SupportFiler {
    id: number;
    roleId?: number | null;
    permissions?: string[];
}

export interface SupportFilingInput {
    words?: unknown;
    whatInstead?: unknown;
    blocking?: unknown;
    creditOk?: unknown;
    envelope?: unknown;
    /** A bug's uploaded picture (lib/storage.ts, the `support` kind). */
    frameKey?: unknown;
    /** The id of the one record on a relation screen (lib/support/screenReach.ts); read only with a picture. */
    frameRecord?: unknown;
    /** The relation that record's page was drawn with; read only with frameRecord, and only to narrow. */
    frameDrawn?: unknown;
}

export interface SupportFilingResult {
    reportId: string;
    /** True when this filing was the same thing inside 60 s, counted as a witness on `reportId`. */
    witnessed: boolean;
    /** Present only when a picture was named and did not go with the report: why, in words (FRAME_WORDS). */
    frameWords?: string;
}

/** Text a member typed, kept as typed but for the control characters Postgres or a screen cannot hold (a line break stays). */
// eslint-disable-next-line no-control-regex -- control characters are exactly what this takes out
const typed = (v: unknown): string => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim() : '');

/** Every view the app has: a member's place or record page, a page that is not a place, and a Client's. */
export function isKnownView(view: string): boolean {
    return itemForView(view) !== null
        || Object.prototype.hasOwnProperty.call(NON_PLACE_LABELS, view)
        || clientItemForView(view) !== null
        || CLIENT_EXTRA_VIEWS.includes(view)
        || SUPPORT_EXTRA_VIEWS.includes(view);
}

/** Views DashboardApp renders that no manifest entry names (the palette's page, the radio dock's, Help's What's coming). */
export const SUPPORT_EXTRA_VIEWS: readonly string[] = ['search', 'radio-control', 'whats-coming'];

/** Every module off: a switch read that failed lets a Client report from nothing a module owns. */
const ALL_OFF: ViewGateContext['features'] = new Proxy({}, { get: () => ({ enabled: false, client_visible: false }) });

/** Reading 1: an ask to Feature asks; a bug with a permission refusal in its console, or on a screen with a help answer, to Ours to answer; else Looks like the app. Read off the envelope as stored. */
export function suggestedLane(kind: FilingKind, envelope: SupportEnvelope): SupportLane {
    if (kind === 'ask') return 'ask';
    const view = envelope.screen?.view ?? null;
    if (view !== null && HELP_ANSWER_ENTRIES.some((a) => a.screens.includes(view))) return 'ours';
    if ((envelope.console ?? []).some((line) => /\b403\b|securitydenial|permission/i.test(line))) return 'ours';
    return 'app';
}

/** Whether the sheet sent this line unstruck: the only case in which the server writes one of its own lines. */
export function envelopeLineSent(raw: unknown, line: SupportEnvelopeLine): boolean {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
    const src = raw as Record<string, unknown>;
    if (Array.isArray(src.struck) && src.struck.includes(line)) return false;
    return src[line] !== undefined && src[line] !== null;
}

const fail = (what: string, error: { code?: string } | null): never => {
    throw new Error(`fileSupportReport: ${what} failed${error?.code ? ` (${error.code})` : ''}`);
};

/** The server's record of the reporter: the role's name, the clearance as it reads, on duty. Not of this org: a cross-org denial. */
export async function reporterRecord(organizationId: string, userId: number): Promise<NonNullable<SupportEnvelope['role']>> {
    const { data, error } = await supabase.from('users')
        .select('id, organization_id, is_duty, clearance_reviewed_at, role:roles!inner(name), clearance_level:security_clearances(level, name)')
        .eq('organization_id', organizationId)
        .eq('id', userId)
        .maybeSingle();
    if (error) fail('the reporter read', error);
    if (!data) {
        throw new SecurityDenial('That member is not in this org.', {
            auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId },
        });
    }
    type ReporterRow = {
        organization_id: string; is_duty?: boolean | null; clearance_reviewed_at: string | null; role?: { name?: unknown } | null;
        clearance_level?: { level?: number | null; name?: unknown } | null;
    };
    const [row] = await lapseClearanceRows([data as unknown as ReporterRow]);
    const clearance = row.clearance_level && typeof row.clearance_level.level === 'number' && typeof row.clearance_level.name === 'string'
        ? { level: row.clearance_level.level, name: row.clearance_level.name }
        : null;
    // Through the envelope's own reader, so the stored role line is bounded and scrubbed like every other.
    const role = pickEnvelope({ role: { name: typeof row.role?.name === 'string' ? row.role.name : null, clearance, onDuty: row.is_duty === true } }).role;
    if (!role) fail('the reporter record', null);
    return role as NonNullable<SupportEnvelope['role']>;
}

/** The screen rule. Null when the screen line is struck or not sent. */
async function checkScreen(organizationId: string, filer: SupportFiler, view: string | null): Promise<void> {
    if (view === null) return;
    if (!isKnownView(view)) throw new BadRequest(SUPPORT_FILE_WORDS.unknownScreen);
    const clientRoleId = await placedClientRoleId(organizationId);
    const isClient = clientRoleId === null || filer.roleId === clientRoleId;
    if (!isClient) return;
    const features = await getOrgFeatures(organizationId);
    const ctx: ViewGateContext = {
        hasPermission: (perm) => permissionSatisfied(filer.permissions, perm),
        isClient: true,
        features: (features as ViewGateContext['features']) ?? ALL_OFF,
        governmentsEnabled: await isGovernmentEnabled(organizationId),
    };
    if (canOpenView(view, ctx) || await opensOnLiveWork(organizationId, filer, view, ctx)) return;
    throw new RenderableDenial(clientRoleId === null ? SUPPORT_FILE_WORDS.clientRoleUnplaced : SUPPORT_FILE_WORDS.clientScreen, {
        auditEvent: clientRoleId === null ? 'authz.client_role.unplaced' : 'authz.support_screen.denied',
        outcome: 'refused',
        clientCode: clientRoleId === null ? 'CLIENT_ROLE_UNPLACED' : 'SUPPORT_SCREEN_REFUSED',
        httpStatus: clientRoleId === null ? 503 : 403,
        fields: { organizationId, userId: filer.id },
    });
}

/**
 * A Marketplace view a Client opens, while the Marketplace is off for them, only for the live work they still have. Asked
 * only for a view that live work would open, and read as the browser reads it (lib/db/marketplace/liveWork.ts), so the
 * server's answer equals the screen's: a Client finishing a contract reports from it.
 */
async function opensOnLiveWork(organizationId: string, filer: SupportFiler, view: string, ctx: ViewGateContext): Promise<boolean> {
    if (marketplaceOnForViewer(ctx)) return false;
    if (!canOpenView(view, { ...ctx, marketplace: { liveContracts: true, waitingReports: true, myReports: true } })) return false;
    const facts = await marketplaceLiveWorkOf(organizationId, filer.id, { off: true, isClient: ctx.isClient, has: ctx.hasPermission });
    return canOpenView(view, { ...ctx, marketplace: facts });
}

/** One of the member's filings in the last hour, as the rate and the double press read it. */
interface RecentFiling {
    id: string;
    created_at: string;
    kind: string;
    fingerprint: string | null;
    words: string;
    what_instead: string | null;
    witness_count: number;
    blocking: boolean;
    credit_ok: boolean;
}
const RECENT_FILING_COLS = 'id, created_at, kind, fingerprint, words, what_instead, witness_count, blocking, credit_ok';

/**
 * The member's first five filings of the last hour, oldest first by (created_at, id). Under the limit that is every one of
 * them, so the double press reads the same rows; five back means the limit is reached.
 */
async function recentFilings(organizationId: string, userId: number, nowMs: number): Promise<RecentFiling[]> {
    const { data, error } = await supabase.from('support_reports')
        .select(RECENT_FILING_COLS)
        .eq('organization_id', organizationId)
        .eq('reporter_id', userId)
        .gte('created_at', new Date(nowMs - HOUR_MS).toISOString())
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(SUPPORT_FILINGS_PER_HOUR);
    if (error || !Array.isArray(data)) fail('the hourly count', error);
    return data as unknown as RecentFiling[];
}

/** The sixth in an hour: told when the oldest of the five ages out. */
function rateRefusal(organizationId: string, userId: number, oldest: RecentFiling | undefined, nowMs: number): RenderableDenial {
    const at = Date.parse(String(oldest?.created_at ?? ''));
    const minutes = Number.isFinite(at) ? (at + HOUR_MS - nowMs) / 60_000 : 60;
    return new RenderableDenial(filingLimitWords(minutes), {
        auditEvent: 'ratelimit.support_file.exceeded',
        outcome: 'rate_limited',
        clientCode: 'SUPPORT_FILE_RATE_LIMITED',
        httpStatus: 429,
        fields: { organizationId, userId },
    });
}

async function writeEvent(organizationId: string, reportId: string, userId: number, act: 'filed' | 'witnessed', words: string | null) {
    return supabase.from('support_report_events').insert({
        organization_id: organizationId, report_id: reportId, actor: 'member', actor_user_id: userId, act, words,
    });
}

/** Words read as the same thing: case, spacing and the ends do not count. */
const sameWords = (a: string | null | undefined, b: string | null | undefined): boolean =>
    (a ?? '').toLowerCase().replace(/\s+/g, ' ').trim() === (b ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** What a filing is, for the double press. `consoleSigned`: its console signature is not empty (a line sent and unstruck). */
export interface FilingThing { kind: FilingKind; fingerprint: string; words: string; whatInstead: string | null; consoleSigned: boolean }

/**
 * The double press: the same member (the rows read are theirs), kind and fingerprint inside 60 s. Where the fingerprint
 * cannot tell two things apart, the same words too: an ask (its fingerprint is the screen it was asked from, so its words
 * and what they do today instead), and a bug with no console signature (none, or the line struck). A second, different
 * thing from one screen is its own report, never folded into the first.
 */
export function isSameThing(
    row: { kind: string; fingerprint: string | null; created_at: string; words: string; what_instead: string | null },
    f: FilingThing,
    nowMs: number,
): boolean {
    if (row.kind !== f.kind || row.fingerprint !== f.fingerprint) return false;
    if (!(Date.parse(row.created_at) >= nowMs - SUPPORT_WITNESS_WINDOW_MS)) return false;
    if (f.kind === 'ask') return sameWords(row.words, f.words) && sameWords(row.what_instead, f.whatInstead);
    return f.consoleSigned || sameWords(row.words, f.words);
}

/** The second filing's own parts a witness keeps: its words (on the event, where they differ), its blocking and its credit. */
interface WitnessParts { words: string; blocking: boolean; creditOk: boolean }

/** A witness's compare-and-set loses only to another press of the same thing, so each lost try is one racing it: past any burst. */
const WITNESS_TRIES = 10;

/**
 * Adds a witness to `hit`: its count, its blocking and credit set where the second filing set them (a yes is never lost), and
 * a `witnessed` event with the second words where they differ. Null when the row is gone.
 */
async function addWitness(organizationId: string, userId: number, hit: RecentFiling, second: WitnessParts): Promise<string | null> {
    let held = { witness_count: hit.witness_count, blocking: hit.blocking, credit_ok: hit.credit_ok };
    for (let attempt = 0; attempt < WITNESS_TRIES; attempt++) {
        const bumped = await supabase.from('support_reports')
            .update({ witness_count: held.witness_count + 1, blocking: held.blocking || second.blocking, credit_ok: held.credit_ok || second.creditOk })
            .eq('organization_id', organizationId).eq('id', hit.id).eq('witness_count', held.witness_count)
            .select('id');
        if (bumped.error) fail('the witness count', bumped.error);
        if ((bumped.data as unknown[] | null)?.length === 1) {
            const event = await writeEvent(organizationId, hit.id, userId, 'witnessed', second.words === hit.words ? null : second.words);
            if (event.error) {
                await supabase.from('support_reports').update(held)
                    .eq('organization_id', organizationId).eq('id', hit.id).eq('witness_count', held.witness_count + 1);
                fail('the witness event', event.error);
            }
            return hit.id;
        }
        const again = await supabase.from('support_reports').select('witness_count, blocking, credit_ok')
            .eq('organization_id', organizationId).eq('id', hit.id).maybeSingle();
        if (again.error) fail('the witness re-read', again.error);
        if (!again.data) return null;
        held = again.data as typeof held;
    }
    return fail(`the witness count (${WITNESS_TRIES} tries)`, null);
}

/** support:file_report (a bug) and support:file_ask (an ask): one filing, or a witness on the last one. */
export async function fileSupportReport(
    organizationId: string,
    filer: SupportFiler,
    kind: FilingKind,
    input: SupportFilingInput,
    nowMs: number = Date.now(),
): Promise<SupportFilingResult> {
    if (!organizationId) throw new Error('fileSupportReport: organizationId is required');
    if (!Number.isSafeInteger(filer?.id) || filer.id <= 0) throw new Error('fileSupportReport: the filer is required');
    if (kind !== 'bug' && kind !== 'ask') throw new Error('fileSupportReport: not a kind a member files');

    const words = typed(input.words);
    if (words === '') throw new BadRequest(kind === 'bug' ? SUPPORT_FILE_WORDS.bugBlank : SUPPORT_FILE_WORDS.askBlank);
    if (Array.from(words).length > SUPPORT_WORDS_MAX) throw new BadRequest(SUPPORT_FILE_WORDS.tooLong);
    const whatInstead = kind === 'ask' ? typed(input.whatInstead) || null : null;
    if (whatInstead !== null && Array.from(whatInstead).length > SUPPORT_WHAT_INSTEAD_MAX) throw new BadRequest(SUPPORT_FILE_WORDS.insteadTooLong);

    const before = await recentFilings(organizationId, filer.id, nowMs);
    if (before.length >= SUPPORT_FILINGS_PER_HOUR) throw rateRefusal(organizationId, filer.id, before[0], nowMs);

    const raw = input.envelope;
    const picked = pickEnvelope(raw);
    await checkScreen(organizationId, filer, picked.screen?.view ?? null);
    // Read whether or not the role line was sent: the reporter's id goes on the row, so they must be of this org.
    const record = await reporterRecord(organizationId, filer.id);
    const envelope: SupportEnvelope = {
        ...picked,
        when: envelopeLineSent(raw, 'when') ? { at: new Date(nowMs).toISOString(), timeZone: envelopeTimeZone(raw) } : null,
        role: envelopeLineSent(raw, 'role') ? record : null,
    };
    if (envelopeStoredBytes(envelope) > SUPPORT_ENVELOPE_MAX_BYTES) fail('the envelope bound', null);
    if (envelope.screen !== null && !isEnvelopeView(envelope.screen.view)) fail('the screen', null);

    const fingerprint = supportFingerprint(kind, envelope);
    const thing: FilingThing = { kind, fingerprint, words, whatInstead, consoleSigned: consoleSignature(envelope.console) !== '' };
    const second: WitnessParts = { words, blocking: kind === 'bug' && input.blocking === true, creditOk: input.creditOk === true };
    // The ordinary double press, one filing after the other: the oldest of the same thing. A newer one may be a duplicate sent at
    // the same moment that its settle step is taking back; the oldest has none ahead of it, so it is never the one taken back. A
    // picture is a bug's alone; a witness never takes one (its first report keeps what it had).
    const frameNamed = kind === 'bug' && input.frameKey !== undefined && input.frameKey !== null && input.frameKey !== '';
    const witnessResult = (reportId: string): SupportFilingResult =>
        ({ reportId, witnessed: true, ...(frameNamed ? { frameWords: FRAME_WORDS.witness } : {}) });
    const pressed = before.find((r) => isSameThing(r, thing, nowMs));
    if (pressed) {
        const witnessOf = await addWitness(organizationId, filer.id, pressed, second);
        if (witnessOf !== null) return witnessResult(witnessOf);
    }

    const claim = frameNamed ? await claimFrameKey(organizationId, { id: filer.id, roleId: filer.roleId ?? null, permissions: filer.permissions }, input.frameKey, envelope.screen?.view ?? null, input.frameRecord, input.frameDrawn) : null;
    let frameWords: string | null = claim && !claim.ok ? claim.words : null;
    // 16.0.6: the clicks and console lines are words off the reporter's screen, read by a triager only under the reach rule
    // (frames.ts triagerEnvelopeRule), so the reporter's reach is recorded with them, picture or none (a claimed picture's own
    // reach, else read now, strictly: a reach that could not be read records none, and no triager is sent those lines).
    const linesHeld = (envelope.clicks ?? []).length > 0 || (envelope.console ?? []).length > 0;
    const lineReach: FrameReach | null = !linesHeld ? null
        : claim?.ok ? claim.reach
            : await snapshotReach(organizationId, { id: filer.id, roleId: filer.roleId ?? null, permissions: filer.permissions }).catch((err: unknown) => {
                log.warn("a reporter's reach could not be read: their clicks and console go to no triager", { organizationId, err });
                return null;
            });
    const row = {
        organization_id: organizationId,
        kind,
        reporter_id: filer.id,
        screen: envelope.screen?.view ?? null,
        words,
        what_instead: whatInstead,
        blocking: second.blocking,
        envelope,
        lane: suggestedLane(kind, envelope),
        credit_ok: second.creditOk,
        fingerprint,
        ...(lineReach !== null ? { frame_reach: lineReach } : {}),
    };
    // 051: the reporter's reach rides with the picture (and, 16.0.6, with the clicks and console lines: the fallback below
    // inserts `row`, which holds no picture and only that reach).
    const withFrame: typeof row & { frame_path?: string; frame_bytes?: number; frame_reach?: FrameReach } = claim?.ok
        ? { ...row, frame_path: claim.path, frame_bytes: claim.bytes, frame_reach: claim.reach }
        : row;
    let inserted = await supabase.from('support_reports')
        .insert(withFrame)
        .select('id').single();
    if (claim?.ok && inserted.error?.code === '23505') {
        // Another filing claimed this key first (046's UNIQUE frame_path): this report goes without it.
        frameWords = FRAME_WORDS.alreadySent;
        inserted = await supabase.from('support_reports').insert(row).select('id').single();
    }
    if (inserted.error || !inserted.data) fail('the report insert', inserted.error);
    const reportId = (inserted.data as { id: string }).id;
    /** This row taken back (its events cascade). One that cannot be is logged: it stands without its filed event. */
    const takeBack = async (why: 'witness' | 'refused' | 'filed event') => {
        const undo = await supabase.from('support_reports').delete().eq('organization_id', organizationId).eq('id', reportId);
        if (undo.error) log.error('a report stands without its filed event', { organizationId, reportId, why, code: undo.error.code });
    };

    // Filings sent at the same moment are settled here, where each sees the others' rows: an earlier one of the same thing
    // takes this one as its witness; past the member's first five of the hour, this one is refused.
    try {
        const after = await recentFilings(organizationId, filer.id, nowMs);
        const at = after.findIndex((r) => r.id === reportId);
        const twin = (at === -1 ? after : after.slice(0, at)).find((r) => isSameThing(r, thing, nowMs));
        if (twin) {
            const witnessOf = await addWitness(organizationId, filer.id, twin, second);
            if (witnessOf !== null) {
                await takeBack('witness');
                return witnessResult(witnessOf);
            }
        }
        if (at === -1) throw rateRefusal(organizationId, filer.id, after[0], nowMs);
    } catch (e) {
        await takeBack('refused');
        throw e;
    }

    const event = await writeEvent(organizationId, reportId, filer.id, 'filed', null);
    if (event.error) {
        await takeBack('filed event');
        fail('the filed event', event.error);
    }
    // A new report is owed to the org's triage holders (./notices.ts), every path that resolves it with it. A witness returned
    // above and owes nothing. The report stands whatever the notice does: the lanes list it either way.
    try { await oweReport(organizationId, reportId, filer.id); }
    catch (err) { log.error('a new report could not be owed to the triage holders', { organizationId, reportId, err }); }
    return { reportId, witnessed: false, ...(frameWords !== null ? { frameWords } : {}) };
}
