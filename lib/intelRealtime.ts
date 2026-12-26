/**
 * Intelligence: its realtime, in ONE place, read by the server's emitter (lib/db/common.ts broadcastToOrg shapes every
 * intel event through `shapeIntelBroadcast`) and by the client's relay (DataCoreContext).
 *
 * Two staff-channel events, id-only.
 *   - `intel_update {}`: something about a subject changed. It names no subject: a subject is listed only to a reader
 *     who can see something about it, and every staff stream hears this. Re-read what you show.
 *   - `bulletin_update { bulletinId?, kind? }`: a bulletin was raised, renewed or ended (kind is one of three words).
 * `warrant_update` is RETIRED (advisories are Intelligence's records): nothing emits it and nothing hears it.
 *
 * The client relays each as a window event REBUILT from those fields alone (never the payload), cooled on ONE key per
 * event with an id-less trailing relay, and only for a viewer who reads Intelligence (`intel:view`).
 *
 * Plain module: no React, no database.
 */

export const INTEL_UPDATE_EVENT = 'app:realtime:intel-update';
export const BULLETIN_UPDATE_EVENT = 'app:realtime:bulletin-update';

/** The cooldown keys: one per event, whatever the id (a flood that rotates ids buys no extra relays). */
export const INTEL_RELAY_KEY = 'relay:intel';
export const BULLETIN_RELAY_KEY = 'relay:bulletin';

export interface IntelUpdateDetail { readonly subjectId?: string }
export const BULLETIN_KINDS = ['raised', 'renewed', 'ended'] as const;
export type BulletinKind = typeof BULLETIN_KINDS[number];
export interface BulletinUpdateDetail { readonly bulletinId?: string; readonly kind?: BulletinKind }

/** What a burst coalesces into: no id, so the page re-reads what it shows and no forged id rides along. */
export const INTEL_COALESCED: IntelUpdateDetail = Object.freeze({});
export const BULLETIN_COALESCED: BulletinUpdateDetail = Object.freeze({});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOf = (v: unknown): string | undefined => (typeof v === 'string' && UUID_RE.test(v) ? v.toLowerCase() : undefined);

/** `intel_update`'s detail: the subject's uuid when it has that shape, else nothing. */
export function intelUpdateDetail(payload: unknown): IntelUpdateDetail {
    if (!payload || typeof payload !== 'object') return {};
    const subjectId = uuidOf((payload as { subjectId?: unknown }).subjectId);
    return subjectId ? { subjectId } : {};
}

/** v15's writer sent `type` (new_bulletin, bulletin_deleted); v16's sends `kind`. Both read as one of three words. */
function bulletinKindOf(p: { kind?: unknown; type?: unknown }): BulletinKind | undefined {
    if (typeof p.kind === 'string' && (BULLETIN_KINDS as readonly string[]).includes(p.kind)) return p.kind as BulletinKind;
    if (p.type === 'new_bulletin') return 'raised';
    if (p.type === 'bulletin_deleted') return 'ended';
    return undefined;
}

/** `bulletin_update`'s detail: the bulletin's uuid and what happened to it, when each has its shape. */
export function bulletinUpdateDetail(payload: unknown): BulletinUpdateDetail {
    if (!payload || typeof payload !== 'object') return {};
    const p = payload as { bulletinId?: unknown; kind?: unknown; type?: unknown };
    const bulletinId = uuidOf(p.bulletinId);
    const kind = bulletinKindOf(p);
    return { ...(bulletinId ? { bulletinId } : {}), ...(kind ? { kind } : {}) };
}

/** The retired event, and what an emit of it becomes on the wire (a re-read of what each viewer shows). */
export const RETIRED_INTEL_EVENTS: Readonly<Record<string, string>> = Object.freeze({ warrant_update: 'intel_update' });

/**
 * The server's last word on an intel event before it leaves (broadcastToOrg): the event it rides as and the payload it
 * may carry, rebuilt from the allowed fields alone. Any other event passes through untouched.
 */
export function shapeIntelBroadcast(event: string, payload: Record<string, unknown>): { event: string; payload: Record<string, unknown> } {
    const renamed = RETIRED_INTEL_EVENTS[event];
    if (renamed) return { event: renamed, payload: {} };
    if (event === 'intel_update') return { event, payload: {} };
    if (event === 'bulletin_update') return { event, payload: { ...bulletinUpdateDetail(payload) } };
    return { event, payload };
}

// ── The author's own bulletin (client) ────────────────────────────────────────────────────────
// The "new bulletin" toast skips the member who raised it. The event carries no author (that would tell every staff
// socket who raised a bulletin they may not read), so the raising tab remembers what it raised: while a raise is in
// flight (its relay can land before its answer) and, once answered, the bulletin's id.
const ownBulletins = new Set<string>();
const OWN_BULLETINS_MAX = 50;
let raising = 0;

/** Run this tab's raise of a bulletin, counting it as its own until the answer names it. */
export async function raiseOwnBulletin<T>(raise: () => Promise<T>): Promise<T> {
    raising += 1;
    try {
        const created = await raise();
        noteOwnBulletin((created as { id?: unknown } | null | undefined)?.id);
        return created;
    } finally {
        raising -= 1;
    }
}

/** The raising tab notes the bulletin it just raised (the create action's answer). */
export function noteOwnBulletin(id: unknown): void {
    const uuid = uuidOf(id);
    if (!uuid) return;
    ownBulletins.add(uuid);
    if (ownBulletins.size > OWN_BULLETINS_MAX) ownBulletins.delete(ownBulletins.values().next().value as string);
}

/** Did this tab raise it (or is a raise of its own still in flight)? */
export function isOwnBulletin(id: unknown): boolean {
    if (raising > 0) return true;
    const uuid = uuidOf(id);
    return !!uuid && ownBulletins.has(uuid);
}
