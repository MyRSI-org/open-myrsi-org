// What an upgraded database still needs from the app: hosted's own list of steps (lib/db/uplift), run by the server, one at a time,
// each written down when it is done. A stop half way carries on where it was. A step that failed is tried again.
import { randomUUID } from 'node:crypto';
import { supabase } from '../supabaseServer.js';
import { THE_ORG_ID } from '../installation.js';
import { log as baseLog } from '../log.js';
import { runUplift } from '../db/uplift/runner.js';
import { UPLIFT_STEPS } from '../db/uplift/registry.js';
import type { UpliftStep } from '../db/uplift/types.js';
import { notify } from '../db/notifications.js';
import { placeClientRole } from '../clientRolePlacement.js';
import { giveAdminNewRights } from './adminRights.js';
import { listOpenMotionVoters } from './motionVoters.js';
import { isBefore, versionOf } from './versions.js';

const log = baseLog.child({ module: 'setup.firstStart' });

export const FIRST_START_KEY = 'first_start';
export interface FirstStartRecord {
    /** The version the database came from; null for a new install. */
    from: string | null;
    /** Step id to the time it was done. For a new install, every step there was: it has nothing to carry over. */
    done: Record<string, string>;
}

export function recordOf(v: unknown): FirstStartRecord | null {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
    const { from, done } = v as Partial<FirstStartRecord>;
    if (done === null || typeof done !== 'object' || Array.isArray(done)) return null;
    return { from: typeof from === 'string' ? from : null, done: { ...done } };
}

export interface FirstStep {
    id: string;
    /** For the setup page. */
    words: string;
    /** The site does not open before it is done: it protects access, or decides what members see of their own. The rest are notices. */
    must: boolean;
    run: (from: string) => Promise<void>;
}

/** Hosted's step with nothing to do here: a plan's member limit. */
export const LEFT_OUT: ReadonlySet<string> = new Set(['console.over_cap_clock']);

/** It looks places up in the location list from UEX, which a server may never have fetched: a convenience, done once the list is there. */
const CAN_FOLLOW: ReadonlySet<string> = new Set(['quartermaster.place_pins']);

/** What each step that writes the organisation's records does, in words. One without words here still runs, and is called what the last line says. */
const WORDS: Readonly<Record<string, string>> = {
    'tools.v16': 'Who can open each external link',
    'roles.client_set': 'What clients can reach',
    'help.v16': 'Who answers reports from members',
    'people_ops.v16': 'Who holds each case in People Ops',
    'personnel.deleted_handles': 'The names of deleted accounts',
    'government.v16': 'What each government office can do',
    'government.vacate_departed': 'Offices held by members who left',
    'fleet.condition_carry': 'The condition of each ship',
    'operations.ship_names': 'The ships named in operations',
    'quartermaster.place_pins': 'Your places on the map',
    'academy.v16': 'Academy courses waiting for review',
    'marketplace.v16': 'Marketplace listings of members who left',
    'console.branding_one_home': "Your organisation's name and look",
};
const NOTICES = 'Notes for your members about what is new';
const ADMIN_RIGHTS: FirstStep = {
    id: 'open.admin_rights', words: 'What your admins can do', must: true, run: (from) => giveAdminNewRights(THE_ORG_ID, from),
};

/** First of all: until it is done, somebody who voted in 15.x could vote again. */
const MOTION_VOTERS: FirstStep = { id: 'open.motion_voters', words: 'Who has voted in secret motions that are still open', must: true, run: listOpenMotionVoters };
/** This edition's own steps, run whatever version the database came from. */
const OWN: readonly FirstStep[] = [MOTION_VOTERS, ADMIN_RIGHTS];

/** A step may refuse this, and only a person can put it right (mark the Client role): the site opens, with every client door shut. */
class ClientRoleUnplaced extends Error {}

async function clientRoleIsUnplaced(): Promise<boolean> {
    const { data, error } = await supabase.from('roles').select('id, name, is_system').eq('organization_id', THE_ORG_ID).order('id').limit(500);
    return !error && Array.isArray(data) && 'unplaced' in placeClientRole(data);
}

async function runHosted(step: UpliftStep): Promise<void> {
    const report = await runUplift({ mode: 'apply', orgFilter: THE_ORG_ID, stepFilter: step.id, version: step.release, client: supabase, notify });
    const said = report.orgs[0]?.steps[0];
    if (said?.status === 'ok') return;
    const why = said?.error ?? 'it did not run';
    if (/Client role/.test(why) && await clientRoleIsUnplaced()) throw new ClientRoleUnplaced(why);
    throw new Error(why);
}

const lineOf = (s: UpliftStep) => versionOf(s.release);
/** Every step newer than the version the database came from: hosted's own order within a line, the lines in theirs. */
export function stepsFor(from: string, registry: readonly UpliftStep[] = UPLIFT_STEPS): FirstStep[] {
    const at = versionOf(from);
    return [...OWN, ...registry.filter((s) => !LEFT_OUT.has(s.id) && isBefore([at[0], at[1], 0], lineOf(s)))
        .map((s, i) => ({ s, i })).sort((a, b) => (isBefore(lineOf(a.s), lineOf(b.s)) ? -1 : isBefore(lineOf(b.s), lineOf(a.s)) ? 1 : a.i - b.i))
        .map(({ s }) => ({ id: s.id, words: WORDS[s.id] ?? NOTICES, must: s.apply !== undefined && !CAN_FOLLOW.has(s.id), run: () => runHosted(s) }))];
}

async function writeRecord(r: FirstStartRecord): Promise<void> {
    const { error } = await supabase.from('settings').upsert({ organization_id: THE_ORG_ID, key: FIRST_START_KEY, value: { ...r } }, { onConflict: 'organization_id,key' });
    if (error) throw Object.assign(new Error('the first-start record was not written'), { code: error.code });
}
async function readRecord(): Promise<FirstStartRecord | null> {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', THE_ORG_ID).eq('key', FIRST_START_KEY).maybeSingle();
    if (error) throw Object.assign(new Error('the first-start record could not be read'), { code: error.code });
    return recordOf(data?.value);
}

// ── One server at a time ───────────────────────────────────────────────────────────────────────────────────────────────

const LEASE = 'first-start';
const LEASE_SECONDS = 60;

/** Holds the lease while `work` runs, renewed as it goes: after a crash another server, or this one restarted, waits at most a minute. */
async function underLease<T>(work: () => Promise<T>): Promise<T | 'busy'> {
    const holder = randomUUID();
    const { data, error } = await supabase.rpc('try_acquire_cron_lock', { p_job_name: LEASE, p_worker_id: holder, p_hold_seconds: LEASE_SECONDS });
    if (error) throw Object.assign(new Error('the first-start work could not be claimed'), { code: error.code });
    if (data !== true) return 'busy';
    const renew = setInterval(() => {
        void supabase.from('cron_locks').update({ locked_until: new Date(Date.now() + LEASE_SECONDS * 1000).toISOString() }).eq('job_name', LEASE).eq('worker_id', holder)
            .then(({ error: e }) => { if (e) log.warn('the first-start lease was not renewed', { code: e.code }); });
    }, 20_000);
    try {
        return await work();
    } finally {
        clearInterval(renew);
        const { error: e } = await supabase.from('cron_locks').delete().eq('job_name', LEASE).eq('worker_id', holder);
        if (e) log.warn('the first-start lease was not let go (it runs out by itself)', { code: e.code });
    }
}

// ── The run ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface FirstStartProgress {
    steps: Array<{ words: string; state: 'done' | 'doing' | 'failed' | 'waiting' }>;
}
export type FirstStartOutcome =
    /** Nothing that must be done is left. `later`: notices, or a step only a person can clear, are still to be tried again. */
    | { open: true; later: boolean }
    | { open: false; busy: boolean; failed: string | null };

/** The steps as the page shows them: each that must be done, and the notes as one line. */
function shown(steps: readonly FirstStep[], done: Record<string, string>, doing: string | null, failed: ReadonlySet<string>): FirstStartProgress {
    const state = (s: FirstStep) => (done[s.id] ? 'done' : failed.has(s.id) ? 'failed' : s.id === doing ? 'doing' : 'waiting');
    const out: FirstStartProgress['steps'] = steps.filter((s) => s.must).map((s) => ({ words: s.words, state: state(s) }));
    const notices = steps.filter((s) => s.words === NOTICES).map(state);
    if (notices.length > 0) out.push({ words: NOTICES, state: notices.every((n) => n === 'done') ? 'done' : notices.includes('doing') ? 'doing' : 'waiting' });
    return { steps: out };
}

/**
 * Runs what is left, in order. Stops at the first step that must be done and was not, so a later step never reads what an earlier one
 * should have written. `cameFrom`: null for a new install, whose steps are written down as not needed.
 */
export async function runFirstStart(cameFrom: string | null, tell: (p: FirstStartProgress) => void, steps?: readonly FirstStep[]): Promise<FirstStartOutcome> {
    const known = await readRecord();
    if (known === null && cameFrom === null) {
        const now = new Date().toISOString();
        await writeRecord({ from: null, done: Object.fromEntries([...OWN.map((s) => s.id), ...UPLIFT_STEPS.map((s) => s.id)].map((id) => [id, now])) });
        return { open: true, later: false };
    }
    // An install that began on v16 has only a later line's steps to run, one day.
    const from = known?.from ?? cameFrom ?? '16.0.0';
    const all = steps ?? stepsFor(from);
    const left = (done: Record<string, string>) => all.filter((s) => !done[s.id]);
    if (known && left(known.done).length === 0) return { open: true, later: false };
    tell(shown(all, known?.done ?? {}, null, new Set()));

    const outcome = await underLease(async (): Promise<FirstStartOutcome> => {
        // Read again under the lease: another server may just have finished some of it.
        const record: FirstStartRecord = (await readRecord()) ?? { from: cameFrom, done: {} };
        const failed = new Set<string>();
        let later = false;
        for (const step of left(record.done)) {
            tell(shown(all, record.done, step.id, failed));
            try {
                await step.run(from);
            } catch (e) {
                const unplaced = e instanceof ClientRoleUnplaced;
                log.error('a first-start step did not finish and will be tried again', { step: step.id, what: step.words, opensWithoutIt: unplaced || !step.must, why: (e as Error)?.message ?? null });
                if (step.must && !unplaced) {
                    failed.add(step.id);
                    tell(shown(all, record.done, null, failed));
                    return { open: false, busy: false, failed: step.words };
                }
                later = true;
                continue;
            }
            record.done[step.id] = new Date().toISOString();
            await writeRecord(record);
            log.info('a first-start step is done', { step: step.id });
            tell(shown(all, record.done, null, failed));
        }
        return { open: true, later };
    });
    return outcome === 'busy' ? { open: false, busy: true, failed: null } : outcome;
}
