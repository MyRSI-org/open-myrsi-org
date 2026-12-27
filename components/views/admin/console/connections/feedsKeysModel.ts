/**
 * Connections › Feeds and keys: the page's pure words. A key row is rebuilt field by field, so nothing else a server row
 * carries (a prefix, a hash) can reach the page.
 */
import type { CredentialAlliance, IntelFeedRow } from '../../../../../lib/intelReads';

export interface ApiKeyRow { id: string; label: string; createdAt: string | null; lastUsedAt: string | null; fingerprint: string | null; alliance: CredentialAlliance | null }

/** A key's fingerprint as the server derives it (six hex digits of its hash), or null: a longer run is never drawn. */
export function fingerprintOf(raw: unknown): string | null {
    return typeof raw === 'string' && /^[0-9A-F]{6}$/.test(raw) ? raw : null;
}

/** The feed's host, for the row (the URL is no credential, but the path adds nothing a reader needs). */
export function hostOf(url: string): string {
    try { return new URL(url).host || url; } catch { return url; }
}

/** A server row's alliance (its id and the partner's name), rebuilt; anything else is none. */
export function landAlliance(raw: unknown): CredentialAlliance | null {
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Record<string, unknown>;
    if (typeof o.allianceId !== 'string' || o.allianceId === '') return null;
    return { allianceId: o.allianceId, partnerName: typeof o.partnerName === 'string' && o.partnerName.trim() !== '' ? o.partnerName : null };
}

/** The provenance chip's words: the partner by name, or a partner that has left. */
export function allianceWords(a: CredentialAlliance): string {
    return `Alliance · ${a.partnerName ?? 'former partner'}`;
}

/** How a feed's state reads on its row: the scheduled pull's last record, or what is known without one. */
export type FeedPullTone = 'ok' | 'warn' | 'risk' | 'mute';
export interface FeedPullState { word: string; tone: FeedPullTone }

/**
 * A feed's state, once, from the scheduled pull's last record; pulled, refused by the partner, or failed, with when. A record
 * whose outcome is not one of the three is said as not known, never as a good pull. With no record, the time anything last
 * came in, or that nothing has been pulled yet. A held pull is recorded as failed (035's CHECK).
 */
export function feedPullState(feed: Pick<IntelFeedRow, 'lastPullAt' | 'lastPullOutcome' | 'lastSyncedAt'>, rel: (iso: string) => string, came: 'Pulled' | 'Received' = 'Pulled'): FeedPullState {
    if (typeof feed.lastPullAt === 'string' && feed.lastPullAt !== '') {
        const at = rel(feed.lastPullAt);
        switch (feed.lastPullOutcome) {
            case 'ok': return { word: `${came} ${at}`, tone: 'ok' };
            case 'refused': return { word: `Refused by the partner ${at}`, tone: 'warn' };
            case 'failed': return { word: `Failed ${at}`, tone: 'risk' };
            default: return { word: `${came} ${at}, result unknown`, tone: 'warn' };
        }
    }
    if (typeof feed.lastSyncedAt === 'string' && feed.lastSyncedAt !== '') return { word: `${came} ${rel(feed.lastSyncedAt)}`, tone: 'mute' };
    return { word: came === 'Received' ? 'Never received' : 'Never pulled', tone: 'mute' };
}

/** `api:list_keys` in its shape (id, label, two dates, the fingerprint, the alliance), or null. Anything else on a row is dropped here. */
export function landKeys(raw: unknown): ApiKeyRow[] | null {
    if (!Array.isArray(raw)) return null;
    const out: ApiKeyRow[] = [];
    for (const k of raw) {
        if (!k || typeof k !== 'object') return null;
        const o = k as Record<string, unknown>;
        if (typeof o.id !== 'string' || typeof o.label !== 'string') return null;
        out.push({
            id: o.id, label: o.label,
            createdAt: typeof o.createdAt === 'string' ? o.createdAt : null,
            lastUsedAt: typeof o.lastUsedAt === 'string' ? o.lastUsedAt : null,
            fingerprint: fingerprintOf(o.fingerprint),
            alliance: landAlliance(o.alliance),
        });
    }
    return out;
}
