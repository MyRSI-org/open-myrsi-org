// The support_frames job, a picture's 90 days.
//
// Daily (lib/cronJobs.ts `support_frames`, run under withCronLease in server.ts). The lease FAILS OPEN, so two replicas can run
// one tick: the transition is claim-first, and only the rows THIS run claimed lose their object.
//
//   1. Due: a report holding a picture (frame_path set) whose closed_at is 90 days ago or more. Every org, whatever its state:
//      this is retention, not a notice, so a suspended or locked org's pictures go on time too. Oldest first by (closed_at, id),
//      in batches of 500, at most 20 a run (the next run takes the rest).
//   2. The claim nulls frame_path and stamps frame_deleted_at, guarded on the path as read and on closed_at still at or before
//      the cutoff (a report reopened since has no closed_at and is never claimed). Then one `frame_deleted` event (actor system).
//      An event that fails puts the path back, so a later run deletes it again; the words, the envelope and the trail stay.
//   3. Only then the object is removed, in this org's own prefix alone. A remove that fails leaves an object nothing refers to:
//      the media GC (lib/orgMediaGc.ts) collects it.
//   4. A merged report closes with its root: the org's answer or decline stamps closed_at on the root alone, and the reporter
//      reads the root's (detail.ts). So a merged report holding a picture and no close of its own is due when its root's
//      closed_at is: read by id in batches of 500, its roots by id in chunks of 100. The claim is guarded on the path, the
//      root and still no close of its own; the root is read again after it, and one no longer closed by the cutoff puts the
//      path back before anything is removed. Then as 2 and 3.
//   5. One sweep-log count line per org (`pruned`), never a member or a report id.
// Never throws.
import { supabase } from '../common.js';
import { FRAME_FOLDER, ORG_PRIVATE_BUCKET } from '../../storage.js';
import { FRAME_KEEP_DAYS } from '../../support/frames.js';
import { quoteFilterValue } from '../../pgrest.js';
import { recordSweepActions } from './log.js';
import { log as baseLog } from '../../log.js';
import type { SweepLogEntry } from '../../sweeps.js';

const log = baseLog.child({ module: 'db.sweeps.supportFrames' });

const JOB = 'support_frames';
/** 90 days after the report closed. */
export const SUPPORT_FRAMES_MS = FRAME_KEEP_DAYS * 86_400_000;
/** Reports claimed per batch, and the batches a run takes. */
export const SUPPORT_FRAMES_BATCH = 500;
const MAX_BATCHES = 20;
/** Roots read by id per request. */
const ROOT_CHUNK = 100;

export interface SupportFramesResult { deleted: number; removed: number; failed: boolean; logged: number }

interface DueRow { id: string; organization_id: string; frame_path: string; closed_at: string }
interface ChildRow { id: string; organization_id: string; frame_path: string; merged_into: string }

interface Run {
    nowIso: string;
    cutoffIso: string;
    result: SupportFramesResult;
    perOrg: Map<string, number>;
}

/**
 * One claimed picture: the event, or the path put back when it fails (or when `stillDue` says no). True when it stands
 * deleted; its key then joins `gone` for removal, in its own org prefix alone.
 */
async function settleClaim(run: Run, r: { id: string; organization_id: string; frame_path: string }, gone: Map<string, string[]>, stillDue?: () => Promise<boolean>): Promise<boolean> {
    const putBack = async () => {
        const back = await supabase.from('support_reports').update({ frame_path: r.frame_path, frame_deleted_at: null })
            .eq('organization_id', r.organization_id).eq('id', r.id).is('frame_path', null).eq('frame_deleted_at', run.nowIso);
        if (back.error) log.error('support frames: a picture stands deleted without its event', { organizationId: r.organization_id, code: back.error.code });
    };
    if (stillDue && !(await stillDue())) { await putBack(); return false; }
    const ev = await supabase.from('support_report_events').insert({
        organization_id: r.organization_id, report_id: r.id, actor: 'system', actor_user_id: null, act: 'frame_deleted', words: null,
    });
    if (ev.error) { await putBack(); run.result.failed = true; return false; }
    run.result.deleted += 1;
    run.perOrg.set(r.organization_id, (run.perOrg.get(r.organization_id) ?? 0) + 1);
    // Only a key in the report's own org prefix is ever removed.
    if (r.frame_path.startsWith(`org/${r.organization_id}/${FRAME_FOLDER}/`) && !r.frame_path.includes('..')) {
        gone.set(r.organization_id, [...(gone.get(r.organization_id) ?? []), r.frame_path]);
    }
    return true;
}

async function removeGone(run: Run, gone: Map<string, string[]>): Promise<void> {
    for (const [organizationId, keys] of gone) {
        const { error: rmError } = await supabase.storage.from(ORG_PRIVATE_BUCKET).remove(keys);
        if (rmError) { log.warn('support frames: objects stay for the media GC', { organizationId, count: keys.length }); run.result.failed = true; continue; }
        run.result.removed += keys.length;
    }
}

/** Steps 1 to 3: the reports closed on their own. */
async function sweepClosed(run: Run): Promise<void> {
    let after: { at: string; id: string } | null = null;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
        let q = supabase.from('support_reports')
            .select('id, organization_id, frame_path, closed_at')
            .not('frame_path', 'is', null)
            .not('closed_at', 'is', null)
            .lte('closed_at', run.cutoffIso);
        if (after) {
            const at = quoteFilterValue(after.at);
            q = q.or(`closed_at.gt.${at},and(closed_at.eq.${at},id.gt.${quoteFilterValue(after.id)})`);
        }
        const { data, error } = await q.order('closed_at', { ascending: true }).order('id', { ascending: true }).limit(SUPPORT_FRAMES_BATCH);
        if (error) { log.warn('support frames: due reports could not be read', { code: error.code }); run.result.failed = true; return; }
        const due = (data ?? []) as DueRow[];
        const gone = new Map<string, string[]>();
        for (const r of due) {
            const claimed = await supabase.from('support_reports')
                .update({ frame_path: null, frame_deleted_at: run.nowIso })
                .eq('organization_id', r.organization_id)
                .eq('id', r.id)
                .eq('frame_path', r.frame_path)
                .lte('closed_at', run.cutoffIso)
                .select('id');
            if (claimed.error) { log.warn('support frames: a claim failed', { code: claimed.error.code }); run.result.failed = true; continue; }
            if (((claimed.data ?? []) as unknown[]).length !== 1) continue;
            await settleClaim(run, r, gone);
        }
        await removeGone(run, gone);
        if (due.length < SUPPORT_FRAMES_BATCH) return;
        const last = due[due.length - 1];
        after = { at: last.closed_at, id: last.id };
    }
}

/** The roots (of one org's merged reports) whose closed_at is at or before the cutoff. Throws on a failed read. */
async function dueRoots(organizationId: string, ids: readonly string[], cutoffIso: string): Promise<Set<string>> {
    const out = new Set<string>();
    for (let i = 0; i < ids.length; i += ROOT_CHUNK) {
        const chunk = ids.slice(i, i + ROOT_CHUNK);
        const { data, error } = await supabase.from('support_reports').select('id')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .not('closed_at', 'is', null)
            .lte('closed_at', cutoffIso)
            .limit(chunk.length);
        if (error) throw new Error(`support frames: the roots could not be read (${error.code ?? 'error'})`);
        for (const r of (data ?? []) as Array<{ id: string }>) out.add(r.id);
    }
    return out;
}

/** Step 4: the merged reports, closed with their roots. */
async function sweepMerged(run: Run): Promise<void> {
    let after: string | null = null;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
        let q = supabase.from('support_reports')
            .select('id, organization_id, frame_path, merged_into')
            .not('frame_path', 'is', null)
            .not('merged_into', 'is', null)
            .is('closed_at', null);
        if (after) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(SUPPORT_FRAMES_BATCH);
        if (error) { log.warn('support frames: merged reports could not be read', { code: error.code }); run.result.failed = true; return; }
        const children = (data ?? []) as ChildRow[];
        const byOrg = new Map<string, ChildRow[]>();
        for (const c of children) byOrg.set(c.organization_id, [...(byOrg.get(c.organization_id) ?? []), c]);
        const gone = new Map<string, string[]>();
        for (const [organizationId, rows] of byOrg) {
            let due: Set<string>;
            try {
                due = await dueRoots(organizationId, [...new Set(rows.map((c) => c.merged_into))], run.cutoffIso);
            } catch (e) {
                log.warn('support frames: an org\'s merged reports wait for the next run', { organizationId, kind: e instanceof Error ? e.name : typeof e });
                run.result.failed = true;
                continue;
            }
            for (const c of rows) {
                if (!due.has(c.merged_into)) continue;
                const claimed = await supabase.from('support_reports')
                    .update({ frame_path: null, frame_deleted_at: run.nowIso })
                    .eq('organization_id', organizationId)
                    .eq('id', c.id)
                    .eq('frame_path', c.frame_path)
                    .eq('merged_into', c.merged_into)
                    .is('closed_at', null)
                    .select('id');
                if (claimed.error) { log.warn('support frames: a claim failed', { code: claimed.error.code }); run.result.failed = true; continue; }
                if (((claimed.data ?? []) as unknown[]).length !== 1) continue;
                await settleClaim(run, c, gone, async () => {
                    try { return (await dueRoots(organizationId, [c.merged_into], run.cutoffIso)).has(c.merged_into); } catch { run.result.failed = true; return false; }
                });
            }
        }
        await removeGone(run, gone);
        if (children.length < SUPPORT_FRAMES_BATCH) return;
        after = children[children.length - 1].id;
    }
}

/** The support_frames cron body (see the file comment). Never throws. */
export async function runSupportFrames(nowMs: number = Date.now()): Promise<SupportFramesResult> {
    const run: Run = {
        nowIso: new Date(nowMs).toISOString(),
        cutoffIso: new Date(nowMs - SUPPORT_FRAMES_MS).toISOString(),
        result: { deleted: 0, removed: 0, failed: false, logged: 0 },
        perOrg: new Map(),
    };
    try {
        await sweepClosed(run);
        await sweepMerged(run);
    } catch (e) {
        run.result.failed = true;
        log.warn('support frames: the run threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    const lines: SweepLogEntry[] = [...run.perOrg].map(([organizationId, count]) => ({ organizationId, job: JOB, subject: 'support_reports', recordId: null, outcome: 'pruned', count }));
    try { run.result.logged = (await recordSweepActions(lines)).written; } catch { run.result.failed = true; }
    return run.result;
}
