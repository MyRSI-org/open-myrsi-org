/**
 * The Operations rework — Maybe and Can't, in their own list, never a roster row: never paid, never on the record,
 * never a seat. "I'm in" is the roster row itself (lib/db/ops.ts setOperationIntent → joinOperation) and deletes the
 * stored answer. Every function here is server-internal and runs AFTER the write guard (lib/db/opPhase.ts) or inside a
 * read the projection already admitted; every read and write is held to the HOST org.
 */
import { supabase, handleSupabaseError } from './common.js';
import { isStoredOperationIntent, type StoredOperationIntent } from '../operations/intent.js';
import { log as baseLog } from '../log.js';
import type { OperationIntentSummary } from '../../types.js';
import { readDoor, type ReadDoor } from './readPace.js';

const log = baseLog.child({ module: 'db.opIntents' });

/** One operation's answers are read at most this many (PostgREST's page; an operation's roster is far smaller). */
export const INTENTS_READ_CAP = 1000;
/** The list read asks for the viewer's own answers this many operations at a time, and this many such reads at once. */
const MY_INTENTS_CHUNK = 100;
const MY_INTENTS_MOST = 6;

export interface StoredIntent {
    userId: number;
    intent: StoredOperationIntent;
    /** The member's name and avatar (the staff's list names them: an ally's member is on no list the host reads). */
    name: string | null;
    avatarUrl: string | null;
}

function scoped(fn: string, hostOrgId: string, operationId: string): void {
    if (!hostOrgId) throw new Error(`${fn}: hostOrgId is required`);
    if (!operationId) throw new Error(`${fn}: operationId is required`);
}

/**
 * The Maybe and Can't answers of one operation, in the host org. NULL when the read failed: the caller says it could
 * not tell, never "0 maybe". A row of an unknown word (none can be stored: 021's CHECK) is skipped and logged.
 */
export async function readStoredIntents(hostOrgId: string, operationId: string): Promise<StoredIntent[] | null> {
    scoped('readStoredIntents', hostOrgId, operationId);
    const { data, error } = await supabase.from('operation_intents')
        .select('user_id, intent, member:users!operation_intents_user_id_fkey(name, avatar_url)')
        .eq('organization_id', hostOrgId)
        .eq('operation_id', operationId)
        .order('user_id', { ascending: true })
        .limit(INTENTS_READ_CAP);
    if (error) {
        log.warn('operation answers could not be read; withheld', { organizationId: hostOrgId, operationId, code: error.code });
        return null;
    }
    const out: StoredIntent[] = [];
    for (const r of (data ?? []) as unknown as Array<{ user_id: number; intent: string; member?: { name?: string | null; avatar_url?: string | null } | null }>) {
        if (isStoredOperationIntent(r.intent)) out.push({ userId: r.user_id, intent: r.intent, name: r.member?.name ?? null, avatarUrl: r.member?.avatar_url ?? null });
        else log.warn('operation answer of an unknown word skipped', { operationId, intent: r.intent });
    }
    return out;
}

/**
 * The viewer's OWN stored answers on these operations (the list read: each card's "Maybe" / "Can't"). Keyed on the
 * viewer's own id and the operation ids the projection already admitted. NULL when a read failed. The chunks run
 * together, through `door` (the list's, beside its seats).
 */
export async function readMyIntents(userId: number | undefined, operationIds: readonly string[], door: ReadDoor = readDoor(MY_INTENTS_MOST)): Promise<Map<string, StoredOperationIntent> | null> {
    const out = new Map<string, StoredOperationIntent>();
    if (typeof userId !== 'number' || operationIds.length === 0) return out;
    const chunks: string[][] = [];
    for (let i = 0; i < operationIds.length; i += MY_INTENTS_CHUNK) chunks.push(operationIds.slice(i, i + MY_INTENTS_CHUNK));
    const answers = await Promise.all(chunks.map((chunk) => door(async () => supabase.from('operation_intents')
        .select('operation_id, intent')
        .eq('user_id', userId)
        .in('operation_id', chunk)
        .order('operation_id', { ascending: true })
        .limit(chunk.length))));
    for (const { data, error } of answers) {
        if (error) {
            log.warn("the viewer's operation answers could not be read; shown as unknown", { userId, code: error.code });
            return null;
        }
        for (const r of (data ?? []) as Array<{ operation_id: string; intent: string }>) {
            if (isStoredOperationIntent(r.intent)) out.set(r.operation_id, r.intent);
        }
    }
    return out;
}

/** Store (or change) a member's Maybe / Can't on the host org's operation. */
export async function storeIntent(hostOrgId: string, operationId: string, userId: number, intent: StoredOperationIntent): Promise<void> {
    scoped('storeIntent', hostOrgId, operationId);
    if (!isStoredOperationIntent(intent)) throw new Error('storeIntent: not a stored answer');
    const { error } = await supabase.from('operation_intents').upsert({
        operation_id: operationId,
        organization_id: hostOrgId,
        user_id: userId,
        intent,
        updated_at: new Date().toISOString(),
    }, { onConflict: 'operation_id,user_id' });
    handleSupabaseError({ error, message: 'Failed to save your answer' });
}

/** Clear a member's stored answer ("I'm in" and a seat taken make them a roster row). */
export async function clearIntent(hostOrgId: string, operationId: string, userId: number): Promise<void> {
    scoped('clearIntent', hostOrgId, operationId);
    const { error } = await supabase.from('operation_intents')
        .delete()
        .eq('organization_id', hostOrgId)
        .eq('operation_id', operationId)
        .eq('user_id', userId);
    handleSupabaseError({ error, message: 'Failed to clear your answer' });
}

/**
 * "12 in · 4 maybe · 2 can't" for every viewer; who said Maybe and Can't to the staff only (`people`). "in" is the
 * roster's count: a stored answer of someone who is on the roster anyway (a seat taken before the answer was
 * cleared) counts as in, never twice.
 */
export function summariseIntents(rosterUserIds: readonly number[], stored: readonly StoredIntent[], withPeople: boolean): OperationIntentSummary {
    const onRoster = new Set(rosterUserIds);
    const answers = stored.filter((s) => !onRoster.has(s.userId));
    const summary: OperationIntentSummary = {
        counts: {
            in: onRoster.size,
            maybe: answers.filter((s) => s.intent === 'maybe').length,
            cant: answers.filter((s) => s.intent === 'cant').length,
        },
    };
    if (withPeople) summary.people = answers.map((s) => ({ userId: s.userId, intent: s.intent, name: s.name, avatarUrl: s.avatarUrl }));
    return summary;
}
