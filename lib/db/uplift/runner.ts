// Foundation 07a — the v16 uplift runner ("schema in the deploy migration; the per-org uplift is
// a separate script"). Driven, once, from the release runbook: AFTER the migrations, BEFORE the
// deploy. Never per request, never a cron entry.
//
// THE RUN
//   1. Refuse to start on a malformed mode, release line or step registry (the WHOLE registry,
//      whichever release is run). Then keep only the steps whose `release` is this run's line —
//      a step belongs to one release for ever (registry.ts). None ⇒ a note, nothing read, exit 0.
//   2. Preflight: one read of `release_notices` and one head count naming
//      `users.release_seen_version` (no member's value comes back). In apply mode either
//      failing REFUSES the run. In a dry-run it is a note, and the report says it cannot
//      tell "already present" from "would write".
//   3. List the orgs by id, KEYSET-paged (`id > the last one seen`, ≤ 500 a page), stopping only
//      on an EMPTY page — a server row cap below the page size (PostgREST's max-rows) shortens a
//      page, it never ends the listing; or resolve `--org` (a uuid or a slug) to exactly one,
//      refusing when nothing matches ("0 orgs processed" must never read as success).
//   4. Visit the orgs ONE AT A TIME (the service-role pool is shared with live traffic), each
//      (org, step) in its own try/catch — one failure is reported and never stops the run.
//      Per step: plan (read-only) → validate → [apply mode] apply → validate → owed work kept
//      away from Clients → notices → owed work. A step's notices are written only after its apply
//      succeeded, so no notice claims a change that did not happen; a bad draft, or owed work
//      whose audience the org's Client role holds, fails the step with nothing of it written.
//
// DRY-RUN IS READ-ONLY BY CONSTRUCTION: the runner's own queries go through the `runner-read`
// guard (context.ts) and every step's through `read`, and `notify` is never called.
//
// The runner does not import the service client or `notify()` — both are injected, so it loads
// without the server's environment (lib/supabaseServer.ts throws at import without it) and the
// tests hand it fakes. It never writes `v16_deployed_at`.

import { log as baseLog } from '../../log.js';
import { isOpaqueServerError } from '../../errors.js';
import { RELEASE_KEY } from '../../version.js';
import {
    RELEASE_LINE_RE, RELEASE_NOTICE_KEY_RE, RELEASE_NOTICE_MODULE_RE, RELEASE_NOTICES_READ_LIMIT,
    releaseNoticeDraftProblems,
} from '../../releaseNotices.js';
import type { ReleaseNoticeDraft } from '../../releaseNotices.js';
import { guardDb } from './context.js';
import {
    clientRoleHoldsPermission, countOwedRows, driftFields, noticeKey, readStoredNotices, writeReleaseNotices,
} from './notices.js';
import type { StoredNotice } from './notices.js';
import { UPLIFT_STEPS, upliftRegistryProblems } from './registry.js';
import type {
    OrgReport, StepOutcome, StepReport, UpliftDb, UpliftMode, UpliftNotify, UpliftOrg, UpliftReport, UpliftStep,
} from './types.js';
import { UNMATCHED_IDS_CAP, UPLIFT_OWED_TYPE, UpliftGuardError, UpliftRefusal, UpliftStepError } from './types.js';

export { formatUpliftReport, upliftExitCode } from './report.js';
export { UpliftRefusal } from './types.js';

const log = baseLog.child({ module: 'db.uplift' });

/** PostgREST caps a response near 1000 rows; a page stays well under it. */
export const ORG_PAGE_SIZE = 500;
/**
 * A hard cap even on the one-shot scan. Counted in PAGES, so a server cap below the page size
 * lowers the org ceiling (1,000 pages of 100 = 100,000 orgs) — the refusal then says so.
 */
const MAX_ORG_PAGES = 1000;
const ORG_COLS = 'id, slug, name, suspended_at';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RunUpliftOptions {
    mode: UpliftMode;
    /** One org, by uuid or slug. Absent ⇒ every org. */
    orgFilter?: string | null;
    /**
     * One step, by id (`--step`). Absent ⇒ every step of the release line. An unknown id, or a step of another release line,
     * refuses before anything is read: re-running a whole line would re-run steps that write against data orgs have changed.
     */
    stepFilter?: string | null;
    /** The release line to key rows on. Default: this build's RELEASE_KEY. */
    version?: string;
    steps?: readonly UpliftStep[];
    /** The service client (apply) — or a fake. */
    client: UpliftDb;
    /** The spine's notify() — or a fake. Never called in a dry-run. */
    notify: UpliftNotify;
    /** The report header's clock (tests pin it). */
    now?: () => Date;
    /** Org listing page size, clamped to 1…ORG_PAGE_SIZE (tests shrink it to prove paging). */
    orgPageSize?: number;
}

type OrgRow = { id: string; slug: string | null; name: string | null; suspended_at: string | null };

const toUpliftOrg = (r: OrgRow): UpliftOrg => ({
    id: String(r.id),
    slug: String(r.slug ?? ''),
    name: String(r.name ?? ''),
    suspended: r.suspended_at !== null && r.suspended_at !== undefined,
});

/** A Postgres / PostgREST error CODE (never its message — that can carry schema and SQL). */
function codeOf(e: unknown): string | null {
    const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
    return typeof code === 'string' && /^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(code) ? code : null;
}

/** ` (CODE)` for a cause that carries one, else nothing. */
const sfx = (cause: unknown): string => {
    const code = codeOf(cause);
    return code ? ` (${code})` : '';
};

/**
 * The words a failure is reported in. The runner's and a step's own errors say what failed; a
 * database or runtime error is reported generically (its code at most) — the full error goes to
 * the structured log on stderr, never into the report.
 */
export function describeUpliftError(e: unknown): string {
    if (e instanceof UpliftStepError || e instanceof UpliftRefusal) return `${e.message}${sfx(e.cause)}`;
    if (e instanceof UpliftGuardError) return e.message;
    if (isOpaqueServerError(e)) return `a database or runtime error${sfx(e)} — details are in the error log`;
    return 'the step failed unexpectedly — details are in the error log';
}

async function preflight(db: UpliftDb, mode: UpliftMode, notes: string[]): Promise<boolean> {
    const notices = await db.from('release_notices').select('id').limit(1);
    // A head count: it fails when the column is missing and returns no member's value — the
    // column is a last-seen proxy the uplift never reads (context.ts).
    const seen = await db.from('users').select('release_seen_version', { count: 'exact', head: true }).limit(1);
    const failed = notices.error ?? seen.error;
    if (!failed) return true;
    const what = notices.error ? 'release_notices' : 'users.release_seen_version';
    if (mode === 'apply') {
        throw new UpliftRefusal(`${what} is not readable${sfx(failed)} — run v16-upgrade.sql first; nothing was written`);
    }
    notes.push(`${what} is not readable here${sfx(failed)} (migration 005 not run?) — this dry-run cannot tell "already present" from "would write"`);
    return false;
}

/**
 * Every org, by id. KEYSET paging (`id > cursor`), not offsets: a page SHORTER than asked for is
 * not the end (PostgREST's max-rows can cap a response below `pageSize` — the old "short page ⇒
 * done" test then processed the first page, printed RESULT: OK and exited 0), and an org created
 * or deleted mid-listing cannot shift a later page onto a repeat or past a skip. Only an EMPTY page
 * ends it. Deduped by id, and a page that does not move the cursor forward refuses the run (a
 * server ignoring the filter would otherwise loop).
 */
async function listOrgs(db: UpliftDb, pageSize: number): Promise<UpliftOrg[]> {
    const byId = new Map<string, UpliftOrg>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_ORG_PAGES; page++) {
        let q = db.from('organizations').select(ORG_COLS);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(pageSize);
        if (error) throw new UpliftRefusal(`could not list the organisations${sfx(error)} — nothing was run`);
        const rows = (data ?? []) as OrgRow[];
        if (rows.length === 0) return [...byId.values()];
        let last: string | null = cursor;
        for (const r of rows) {
            const org = toUpliftOrg(r);
            if (!byId.has(org.id)) byId.set(org.id, org);
            if (last === null || org.id > last) last = org.id;
        }
        if (last === null || (cursor !== null && last <= cursor)) {
            throw new UpliftRefusal('the organisation listing did not move forward — nothing was run');
        }
        cursor = last;
    }
    throw new UpliftRefusal(`the organisation listing did not end within ${MAX_ORG_PAGES} pages — raise MAX_ORG_PAGES in lib/db/uplift/runner.ts deliberately`);
}

async function resolveOrg(db: UpliftDb, filter: string): Promise<UpliftOrg> {
    const value = filter.trim();
    if (!value) throw new UpliftRefusal('--org is empty');
    const column = UUID_RE.test(value) ? 'id' : 'slug';
    const { data, error } = await db.from('organizations')
        .select(ORG_COLS)
        .eq(column, column === 'id' ? value.toLowerCase() : value)
        .limit(1)
        .maybeSingle();
    if (error) throw new UpliftRefusal(`could not look the organisation up${sfx(error)} — nothing was run`);
    if (!data) throw new UpliftRefusal(`no organisation has the ${column === 'id' ? 'id' : 'slug'} "${value}" — nothing was run`);
    return toUpliftOrg(data as OrgRow);
}

const emptyStepReport = (stepId: string): StepReport => ({
    stepId,
    status: 'failed',
    error: null,
    carried: 0,
    defaulted: [],
    unmatched: { count: 0, ids: [] },
    notices: { written: 0, alreadyPresent: 0, wouldWrite: 0, drift: [] },
    owed: { written: 0, recipients: 0, alreadyPresent: 0, wouldWrite: 0, noRecipient: [] },
    noticeAudiences: [],
});

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/** A step's outcome, checked for shape and with the unmatched ids capped. */
function normaliseOutcome(o: unknown): StepOutcome {
    const bad = () => new UpliftStepError('the step returned a malformed outcome');
    if (typeof o !== 'object' || o === null) throw bad();
    const { notices, carried, defaulted, unmatched } = o as Partial<StepOutcome>;
    if (!Array.isArray(notices) || !isCount(carried) || !Array.isArray(defaulted)) throw bad();
    if (!defaulted.every((d) => typeof d?.what === 'string' && d.what.trim() !== '' && typeof d.rule === 'string' && /^D-\d{1,4}$/.test(d.rule))) throw bad();
    if (typeof unmatched !== 'object' || unmatched === null || !isCount(unmatched.count) || !Array.isArray(unmatched.ids)
        || !unmatched.ids.every((id) => typeof id === 'string')) throw bad();
    const ids = unmatched.ids.slice(0, UNMATCHED_IDS_CAP);
    return {
        notices,
        carried,
        defaulted: defaulted.map((d) => ({ what: d.what, rule: d.rule })),
        unmatched: { count: Math.max(unmatched.count, unmatched.ids.length), ids },
    };
}

/** Everything wrong with a step's drafts; a non-empty answer fails the step before anything is written. */
function draftProblems(step: UpliftStep, drafts: readonly ReleaseNoticeDraft[]): string[] {
    const out: string[] = [];
    const declared = new Set(step.owedSources.map((s) => s.source));
    const keys = new Set<string>();
    drafts.forEach((d, i) => {
        const named = typeof d?.module === 'string' && RELEASE_NOTICE_MODULE_RE.test(d.module)
            && typeof d.key === 'string' && RELEASE_NOTICE_KEY_RE.test(d.key);
        const label = named ? `notice ${noticeKey(d.module, d.key)}` : `notice #${i + 1}`;
        if (typeof d !== 'object' || d === null) {
            out.push(`${label}: not a draft`);
            return;
        }
        for (const p of releaseNoticeDraftProblems(d)) out.push(`${label}: ${p}`);
        if (named) {
            const k = noticeKey(d.module, d.key);
            if (keys.has(k)) out.push(`${label}: drafted twice`);
            keys.add(k);
        }
        const action = d.action ?? null;
        if (action !== null && !declared.has(action.source)) {
            out.push(`${label}: owed work "${String(action.source)}" is not declared by the step — refused`);
        }
    });
    return out;
}

function checkDrafts(step: UpliftStep, outcome: StepOutcome): void {
    const problems = draftProblems(step, outcome.notices);
    if (problems.length > 0) throw new UpliftStepError(`refused, nothing of this step was written — ${problems.join('; ')}`);
}

interface RunState {
    mode: UpliftMode;
    version: string;
    client: UpliftDb;
    runnerDb: UpliftDb;
    notify: UpliftNotify;
    canReadNotices: boolean;
}

/** Per org: which step drafted each notice key, and how many notices the org holds so far. */
interface OrgClaims {
    byKey: Map<string, string>;
    count: number;
}

async function settleNotices(state: RunState, org: UpliftOrg, drafts: readonly ReleaseNoticeDraft[], rep: StepReport): Promise<void> {
    if (drafts.length === 0) return;
    const tally = rep.notices;
    if (state.mode === 'dry-run' && !state.canReadNotices) {
        tally.wouldWrite = drafts.length;
        return;
    }
    let written = new Set<string>();
    let stored: Map<string, StoredNotice>;
    if (state.mode === 'apply') {
        ({ written, stored } = await writeReleaseNotices(state.runnerDb, org.id, state.version, drafts));
    } else {
        stored = await readStoredNotices(state.runnerDb, org.id, state.version, drafts);
    }
    for (const d of drafts) {
        const k = noticeKey(d.module, d.key);
        if (written.has(k)) {
            tally.written++;
            continue;
        }
        const row = stored.get(k);
        if (!row) {
            if (state.mode === 'dry-run') {
                tally.wouldWrite++;
                continue;
            }
            throw new UpliftStepError(`notice ${k} was neither written nor found afterwards`);
        }
        tally.alreadyPresent++;
        const fields = driftFields(org.id, state.version, d, row);
        if (fields.length > 0) tally.drift.push({ module: d.module, key: d.key, fields });
    }
}

/**
 * Owed work never reaches a Client. A Client role that holds the audience permission means the
 * org's roles drifted, and the step is refused whole rather than quietly asking fewer people than
 * its notice names. Checked for every owed draft BEFORE anything of the step is written, in both
 * modes — so a dry-run shows the refusal the apply would hit.
 */
async function assertOwedSkipsClients(state: RunState, org: UpliftOrg, drafts: readonly ReleaseNoticeDraft[]): Promise<void> {
    for (const d of drafts) {
        const action = d.action ?? null;
        if (action === null) continue;
        const audience = d.audiencePermission;
        if (audience === null) throw new UpliftStepError('owed work needs a permission audience');
        if (await clientRoleHoldsPermission(state.runnerDb, org.id, audience)) {
            throw new UpliftStepError(`refused, nothing of this step was written — owed work "${action.source}" is addressed to ${audience}, which this org's Client role holds; a Client must never be handed owed work`);
        }
    }
}

async function settleOwed(state: RunState, step: UpliftStep, org: UpliftOrg, drafts: readonly ReleaseNoticeDraft[], rep: StepReport): Promise<void> {
    const tally = rep.owed;
    for (const d of drafts) {
        const action = d.action ?? null;
        if (action === null) continue;
        const declared = step.owedSources.find((s) => s.source === action.source);
        const audience = d.audiencePermission;
        // Both are already guaranteed by checkDrafts; restated so a refactor cannot make them silent.
        if (!declared) throw new UpliftStepError(`owed work "${action.source}" is not declared by the step — refused`);
        if (audience === null) throw new UpliftStepError('owed work needs a permission audience');
        if (await countOwedRows(state.runnerDb, org.id, action.source, action.sourceId) > 0) {
            tally.alreadyPresent++;
            continue;
        }
        if (state.mode === 'dry-run') {
            tally.wouldWrite++;
            continue;
        }
        const res = await state.notify({
            organizationId: org.id,
            to: { permission: audience },
            kind: 'action',
            category: declared.category,
            type: UPLIFT_OWED_TYPE,
            source: action.source,
            sourceId: action.sourceId,
            title: d.title,
            body: d.body,
            link: d.link ?? null,
            voice: 'build',
            push: false,
        });
        if (res.recipientIds.length === 0) {
            tally.noRecipient.push(`${action.source}:${action.sourceId}`);
        } else {
            tally.written++;
            tally.recipients += res.notificationIds.length;
        }
    }
}

async function runStep(state: RunState, step: UpliftStep, org: UpliftOrg, claims: OrgClaims): Promise<StepReport> {
    const rep = emptyStepReport(step.id);
    try {
        if (!org.id) throw new Error('runStep: organizationId is required');
        const readCtx = { org, db: guardDb(state.client, 'read', `step ${step.id}`) };
        let outcome = normaliseOutcome(await step.plan(readCtx));
        checkDrafts(step, outcome);
        if (state.mode === 'apply' && step.apply) {
            const writeCtx = { ...readCtx, write: guardDb(state.client, 'step', `step ${step.id}`) };
            outcome = normaliseOutcome(await step.apply(writeCtx, outcome));
            checkDrafts(step, outcome);
        }
        rep.carried = outcome.carried;
        rep.defaulted = outcome.defaulted;
        rep.unmatched = outcome.unmatched;

        const drafts = outcome.notices;
        for (const d of drafts) {
            const other = claims.byKey.get(noticeKey(d.module, d.key));
            if (other !== undefined) throw new UpliftStepError(`notice ${noticeKey(d.module, d.key)} is also drafted by step ${other} — refused`);
        }
        if (claims.count + drafts.length > RELEASE_NOTICES_READ_LIMIT) {
            throw new UpliftStepError(`the org would hold more than ${RELEASE_NOTICES_READ_LIMIT} notices for this release — the reader stops there`);
        }
        for (const d of drafts) claims.byKey.set(noticeKey(d.module, d.key), step.id);
        claims.count += drafts.length;
        rep.noticeAudiences = drafts.map((d) => d.audiencePermission);

        await assertOwedSkipsClients(state, org, drafts);
        await settleNotices(state, org, drafts, rep);
        await settleOwed(state, step, org, drafts, rep);
        rep.status = 'ok';
    } catch (e) {
        rep.status = 'failed';
        rep.error = describeUpliftError(e);
        log.error('uplift step failed', { organizationId: org.id, stepId: step.id, err: e });
    }
    return rep;
}

/**
 * The runner's OWN database handle: presence-banned always, and read-only in a dry-run — so a
 * dry-run cannot write even if a code path below forgot which mode it was in.
 */
export const runnerDbFor = (client: UpliftDb, mode: UpliftMode): UpliftDb =>
    guardDb(client, mode === 'apply' ? 'runner' : 'runner-read', 'uplift runner');

/**
 * Run the uplift. Resolves with the report (a failed step is IN the report — the script exits 1
 * on it); rejects with UpliftRefusal when the run could not start (the script exits 2).
 */
export async function runUplift(opts: RunUpliftOptions): Promise<UpliftReport> {
    const { mode, client, notify } = opts;
    if (mode !== 'dry-run' && mode !== 'apply') throw new UpliftRefusal('the mode must be dry-run or apply');
    const version = opts.version ?? RELEASE_KEY;
    if (typeof version !== 'string' || !RELEASE_LINE_RE.test(version)) throw new UpliftRefusal('the release line must be major.minor (e.g. 16.0)');
    // The WHOLE registry is checked, whichever release this run is for: a malformed entry never
    // half-runs, and a step with no (or a malformed) release is refused rather than silently skipped.
    const registry = opts.steps ?? UPLIFT_STEPS;
    const problems = upliftRegistryProblems(registry);
    if (problems.length > 0) throw new UpliftRefusal(`the step registry is malformed — ${problems.join('; ')}`);
    // A step belongs to one release for ever: the 16.1 run never re-runs a 16.0 step (its notices
    // would be re-keyed under 16.1 and shown again to every member who acknowledged 16.0).
    const stepFilter = opts.stepFilter ?? null;
    if (stepFilter !== null) {
        const named = registry.find((s) => s.id === stepFilter);
        if (!named) throw new UpliftRefusal(`unknown step "${stepFilter}" — nothing was run`);
        if (named.release !== version) throw new UpliftRefusal(`the step "${stepFilter}" belongs to release ${named.release}, not ${version} — nothing was run`);
    }
    const steps = registry.filter((s) => s.release === version && (stepFilter === null || s.id === stepFilter));
    const pageSize = Math.min(Math.max(Math.floor(opts.orgPageSize ?? ORG_PAGE_SIZE), 1), ORG_PAGE_SIZE);
    const startedAt = (opts.now ?? (() => new Date()))().toISOString();
    const orgFilter = opts.orgFilter ?? null;

    const notes: string[] = [];
    const report: UpliftReport = {
        version,
        mode,
        startedAt,
        orgFilter,
        steps: steps.map((s) => ({ id: s.id, module: s.module, rule: s.rule })),
        notes,
        orgs: [],
    };
    if (steps.length === 0) {
        // Nothing to run, so nothing is read: no preflight, no org listing.
        notes.push(`no uplift step belongs to release ${version} — nothing to write`);
        return report;
    }

    const runnerDb = runnerDbFor(client, mode);
    const canReadNotices = await preflight(runnerDb, mode, notes);
    const orgs = orgFilter !== null ? [await resolveOrg(runnerDb, orgFilter)] : await listOrgs(runnerDb, pageSize);
    orgs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    const state: RunState = { mode, version, client, runnerDb, notify, canReadNotices };
    for (const org of orgs) {
        const claims: OrgClaims = { byKey: new Map(), count: 0 };
        const orgReport: OrgReport = { id: org.id, slug: org.slug, name: org.name, suspended: org.suspended, steps: [] };
        for (const step of steps) orgReport.steps.push(await runStep(state, step, org, claims));
        report.orgs.push(orgReport);
    }
    return report;
}
