// Secret motions that were open while the database came from 15.x. 15.x knew who had voted only by a mark made with a key of this
// server; v16 keeps a list of voters instead. Only the server can turn one into the other, and until it has, somebody who voted could
// vote again: so this is done before the site opens. The marks and the names are never logged, stored or sent anywhere else.
import { createHmac } from 'node:crypto';
import { supabase } from '../supabaseServer.js';
import { THE_ORG_ID } from '../installation.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'setup.motionVoters' });

export const OPEN_MOTIONS_KEY = 'open_secret_motions';
const NOTES_KEY = 'upgrade_notes';
export const VOTERS_MISSED_NOTE = 'A secret motion was open during the upgrade and not every voter could be recognised. Close it soon: someone who has voted could vote in it again.';

/** What 15.x may have made its marks with, the first that was set. Any of them can have changed while the vote was open, so each is tried. */
const KEY_NAMES = ['BALLOT_PEPPER', 'SECRETS_ENCRYPTION_KEY', 'JWT_SECRET', 'SECRETS_ENCRYPTION_KEY_PREVIOUS', 'SECRETS_ENCRYPTION_KEY_OLD'] as const;
const keys = (): string[] => [...new Set(KEY_NAMES.map((n) => process.env[n]).filter((v): v is string => Boolean(v)))];

/** 15.x's mark, to the letter (its lib/db/government/internal.ts, computeVoterHash). */
export const voterMark = (key: string, motionId: number, userId: number): string => createHmac('sha256', key).update(`${motionId}:${userId}`).digest('hex');
const MARK_RE = /^[0-9a-f]{64}$/;

const PAGE = 1_000;
interface Answer { data: unknown; error: { code?: string } | null }
const failed = (what: string, error: { code?: string }): Error => Object.assign(new Error(what), { code: error.code });

/** Every row, a page at a time in a fixed order. A page that fails stops the work: a voter left out could vote again. */
async function readAll<T>(what: string, page: (from: number, to: number) => PromiseLike<Answer>): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await page(from, from + PAGE - 1);
        if (error || !Array.isArray(data)) throw failed(`${what} could not be read`, error ?? {});
        out.push(...data as T[]);
        if (data.length < PAGE) return out;
    }
}

async function readSetting(key: string): Promise<unknown> {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', THE_ORG_ID).eq('key', key).maybeSingle();
    if (error) throw failed('a setting of the upgrade could not be read', error);
    return (data as { value?: unknown } | null)?.value ?? null;
}

async function noteMissedVoters(): Promise<void> {
    const saved = await readSetting(NOTES_KEY);
    const notes = Array.isArray(saved) ? saved.filter((n): n is string => typeof n === 'string') : [];
    if (notes.includes(VOTERS_MISSED_NOTE)) return;
    const { error } = await supabase.from('settings').upsert({ organization_id: THE_ORG_ID, key: NOTES_KEY, value: [...notes, VOTERS_MISSED_NOTE] }, { onConflict: 'organization_id,key' });
    if (error) throw failed('the note about a secret motion was not written', error);
}

/** May run again after any stop: the database takes a motion off the setting in the same step that lists its voters. */
export async function listOpenMotionVoters(): Promise<void> {
    const open = await readSetting(OPEN_MOTIONS_KEY);
    if (open === null) return;
    if (!Array.isArray(open) || !open.every((m): m is number => Number.isSafeInteger(m))) throw new Error('the list of open secret motions is not a list of motions');
    // Members who have left too: they voted while they were here.
    const people = await readAll<{ id: number }>('the members', (from, to) => supabase.from('users').select('id').eq('organization_id', THE_ORG_ID).order('id').range(from, to));
    for (const motion of open) {
        const votes = await readAll<{ voter_hash: string | null }>('the marks of a secret motion', (from, to) => supabase.from('government_motion_votes').select('voter_hash')
            .eq('organization_id', THE_ORG_ID).eq('motion_id', motion).order('voter_hash').range(from, to));
        const marks = new Set(votes.map((v) => v.voter_hash).filter((h): h is string => typeof h === 'string' && MARK_RE.test(h)));
        const mine = keys();
        const voters = people.filter((p) => mine.some((k) => marks.has(voterMark(k, motion, p.id)))).map((p) => p.id);
        // Before the call: after it the marks are gone, and a stop in between would leave nothing to say it by.
        if (voters.length < marks.size) await noteMissedVoters();
        const { data, error } = await (supabase as unknown as { rpc(f: string, a: Record<string, unknown>): PromiseLike<Answer> }).rpc('list_motion_voters', { p_motion: motion, p_voters: voters });
        if (error) throw failed('the voters of a secret motion were not listed', error);
        const missed = typeof data === 'number' ? data : 0;
        if (missed > 0) await noteMissedVoters();
        log.info('an open secret motion has its list of voters', { motion, unrecognised: missed });
    }
}
