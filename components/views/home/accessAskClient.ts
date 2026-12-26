import apiService from '../../../services/apiService';
import {
    ACCESS_ASK_WORDS, HOLDER_NAMES_MAX, isAskStatus, isHolderNameable,
    type AccessAskRow, type HolderAnswer, type MyAccessAsk, type PermissionHoldersAnswer,
} from '../../../lib/accessAsks';

/**
 * The browser's side of an ask for access. The three reads (lib/db/accessAsks.ts answers them) and the three acts, each
 * landed defensively: an answer that is not the shape the screens draw is a failed read, never an empty one.
 */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPerson = (v: unknown): v is { id: number; name: string; avatarUrl: string | null } =>
    isObj(v) && typeof v.id === 'number' && typeof v.name === 'string' && (v.avatarUrl === null || v.avatarUrl === undefined || typeof v.avatarUrl === 'string');

function landHolder(v: unknown): HolderAnswer | null {
    if (!isObj(v)) return null;
    if (v.state === 'unavailable') return { state: 'unavailable' };
    if (v.state !== 'ok' || !Array.isArray(v.ids) || !v.ids.every((id) => typeof id === 'number') || typeof v.more !== 'boolean') return null;
    return { state: 'ok', ids: v.ids as number[], more: v.more };
}

/** The names the screens may ask about: the allowlist's, once each, at most the read's nine. */
export const holderNamesOf = (names: readonly string[]): string[] =>
    [...new Set(names.filter(isHolderNameable))].slice(0, HOLDER_NAMES_MAX);

/** `permission_holders`: who holds each name. Throws on a failed read or an answer of another shape. */
export async function readHolders(names: readonly string[]): Promise<PermissionHoldersAnswer> {
    const raw: unknown = await apiService.getStateSubset(`permission_holders&names=${encodeURIComponent(names.join(','))}`);
    if (!isObj(raw) || !isObj(raw.holders) || !Array.isArray(raw.people)) throw new Error('permission_holders: unexpected answer');
    const holders: Record<string, HolderAnswer> = {};
    for (const name of names) {
        const landed = landHolder(raw.holders[name]);
        if (landed) holders[name] = landed;
    }
    const people = raw.people.filter(isPerson).map((p) => ({ id: p.id, name: p.name, avatarUrl: p.avatarUrl ?? null }));
    return { holders, people };
}

/** `my_access_asks`: the member's own last asks, newest first. Throws on a failed read. */
export async function readMyAsks(): Promise<MyAccessAsk[]> {
    const raw: unknown = await apiService.getStateSubset('my_access_asks');
    if (!isObj(raw) || !Array.isArray(raw.asks)) throw new Error('my_access_asks: unexpected answer');
    const out: MyAccessAsk[] = [];
    for (const a of raw.asks) {
        if (!isObj(a) || typeof a.id !== 'string' || typeof a.key !== 'string' || !isAskStatus(a.status) || typeof a.at !== 'string') continue;
        out.push({
            id: a.id, key: a.key, status: a.status, at: a.at,
            ...(typeof a.words === 'string' ? { words: a.words } : {}),
            ...(typeof a.askAgainAt === 'string' ? { askAgainAt: a.askAgainAt } : {}),
        });
    }
    return out;
}

/** `access_asks?after=`: one page of the open asks, oldest first. Throws on a failed read. */
export async function readAskQueue(after: string | null): Promise<{ rows: AccessAskRow[]; next: string | null }> {
    const raw: unknown = await apiService.getStateSubset(after === null ? 'access_asks' : `access_asks&after=${encodeURIComponent(after)}`);
    if (!isObj(raw) || !Array.isArray(raw.asks)) throw new Error('access_asks: unexpected answer');
    const rows: AccessAskRow[] = [];
    for (const a of raw.asks) {
        if (!isObj(a) || typeof a.id !== 'string' || typeof a.memberId !== 'number' || typeof a.key !== 'string' || typeof a.reason !== 'string' || typeof a.at !== 'string') continue;
        rows.push({ id: a.id, member: isPerson(a.member) ? { id: a.member.id, name: a.member.name, avatarUrl: a.member.avatarUrl ?? null } : null, memberId: a.memberId, key: a.key, reason: a.reason, at: a.at });
    }
    return { rows, next: typeof raw.next === 'string' ? raw.next : null };
}

export const askAccess = (key: string, reason: string): Promise<unknown> => apiService.rpc('personnel:ask_access', { key, reason });
export const withdrawAsk = (id: string): Promise<unknown> => apiService.rpc('personnel:withdraw_access_ask', { id });

/** A decline: `granted` when the member already holds it (the server closed the ask instead). */
export async function declineAsk(id: string, words: string): Promise<{ outcome: 'declined' | 'granted'; message: string | null }> {
    const raw: unknown = await apiService.rpc('personnel:decline_access_ask', { id, words });
    const data = isObj(raw) && isObj(raw.data) ? raw.data : raw;
    if (isObj(data) && data.outcome === 'granted') return { outcome: 'granted', message: typeof data.message === 'string' ? data.message : ACCESS_ASK_WORDS.nowHeld };
    return { outcome: 'declined', message: null };
}

/** A refusal (a 4xx) can mean the ask moved under the viewer (closed, held now, asked already): the caller reads again. */
export function isAskRefusal(e: unknown): boolean {
    const status = e instanceof Error ? (e as Error & { status?: number }).status : undefined;
    return typeof status === 'number' && status < 500;
}

/** The server's refusal in its own words (a 4xx says why); anything else, or a 5xx, is the generic retry line. */
export function askRefusal(e: unknown, fallback: string = ACCESS_ASK_WORDS.failed): string {
    if (!(e instanceof Error)) return fallback;
    const status = (e as Error & { status?: number }).status;
    if (typeof status !== 'number' || status >= 500) return fallback;
    const words = e.message.replace(/\s*\(ref: [^)]*\)\s*$/, '').trim();
    return words === '' ? fallback : words;
}
