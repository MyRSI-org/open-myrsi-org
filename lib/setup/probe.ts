// What the database is, before anything is done with it. Reads only.
import { supabase } from '../supabaseServer.js';
import { withFastFailReads } from '../fastFailReads.js';
import { THE_ORG_ID } from '../installation.js';

/** `v16`: the stamp is there. Whether the first-start work is finished is in `firstStart` (lib/setup/firstStart.ts). */
export type Found = 'unreadable' | 'empty' | 'upgrade' | 'v16';
export interface Reading {
    found: Found;
    /** The version the database came from, where the upgrade file wrote it. */
    cameFrom: string | null;
    firstStart: unknown;
    licence: unknown;
    notes: string[];
}

const NOTHING = { cameFrom: null, firstStart: null, licence: null, notes: [] };
/** A read that never answers must not hold the next look. */
const PATIENCE_MS = 8_000;

const words = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
/** No such table: the REST layer's own code, or Postgres's. */
export const isMissingTable = (code: string | undefined): boolean => code === 'PGRST205' || code === '42P01';

/** By key alone: before the upgrade `settings` has no organization_id, and after it there is one organisation. */
export async function readDatabase(): Promise<Reading> {
    let answer: { data: Array<{ key: string; value: unknown }> | null; error: { code?: string } | null };
    try {
        answer = await withFastFailReads(async () => supabase.from('settings').select('key, value')
            .in('key', ['schema_version', 'upgraded_from', 'upgrade_notes', 'first_start', 'licence_accepted']).limit(20)
            .abortSignal(AbortSignal.timeout(PATIENCE_MS)));
    } catch {
        return { found: 'unreadable', ...NOTHING };
    }
    if (answer.error) return { found: isMissingTable(answer.error.code) ? 'empty' : 'unreadable', ...NOTHING };
    if (!Array.isArray(answer.data)) return { found: 'unreadable', ...NOTHING };
    const by = new Map(answer.data.map((r) => [r.key, r.value]));
    if (!/^16\./.test(words(by.get('schema_version')) ?? '')) return { found: 'upgrade', ...NOTHING };
    const notes = by.get('upgrade_notes');
    return {
        found: 'v16', cameFrom: words(by.get('upgraded_from')), firstStart: by.get('first_start') ?? null, licence: by.get('licence_accepted') ?? null,
        notes: Array.isArray(notes) ? notes.filter((n): n is string => typeof n === 'string') : [],
    };
}

/** After the database file ran, the REST layer reads the new tables a moment later. Until it does, nothing may be read or written. */
export async function newTablesAnswer(): Promise<boolean> {
    try {
        return await withFastFailReads(async () => {
            const org = await supabase.from('organizations').select('id').eq('id', THE_ORG_ID).limit(1).abortSignal(AbortSignal.timeout(PATIENCE_MS));
            if (org.error || org.data?.length !== 1) return false;
            const { error } = await supabase.from('release_notices').select('id').limit(1).abortSignal(AbortSignal.timeout(PATIENCE_MS));
            return !error;
        });
    } catch {
        return false;
    }
}
