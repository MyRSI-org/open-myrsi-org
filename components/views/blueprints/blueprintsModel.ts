// Every act mirrors a server gate (api/actions/blueprints.ts); hiding one here is never
// the security.

import type { BlueprintRequest, BlueprintRequestStatus } from '../../../types';

export type BlueprintPage = 'requests' | 'craftable' | 'registry';
export const BLUEPRINT_PAGE_VIEW: Record<BlueprintPage, string> = {
    requests: 'blueprints',
    craftable: 'blueprints-craftable',
    registry: 'blueprints-registry',
};
/** The realtime relay DataCore dispatches on `blueprint_update` (staff channel). */
export const BLUEPRINT_SIGNAL = 'app:realtime:blueprints-refresh';

/** Open · Claimed · Ready · Delivered · Completed · Cancelled. */
export const CRAFT_WORD: Record<BlueprintRequestStatus, string> = {
    open: 'Open', claimed: 'Claimed', ready: 'Ready', delivered: 'Delivered', completed: 'Completed', cancelled: 'Cancelled',
};

export interface BlueprintViewer {
    id: number | null;
    isClient: boolean;
    has: (perm: string) => boolean;
}

export interface BlueprintCan {
    register: boolean;
    request: boolean;
    craft: boolean;
    manage: boolean;
    /** The moderator escapes run under the normal path's permission, so manage alone is not enough (the dispatcher). */
    moderateRelease: boolean;
    moderateCancel: boolean;
}

export function blueprintCan(v: BlueprintViewer): BlueprintCan {
    const manage = !v.isClient && v.has('blueprint:manage');
    return {
        register: !v.isClient && v.has('blueprint:register'),
        request: v.has('blueprint:request'),
        craft: !v.isClient && v.has('blueprint:craft'),
        manage,
        moderateRelease: manage && v.has('blueprint:craft'),
        moderateCancel: manage && v.has('blueprint:request'),
    };
}

export type RequestScope = 'craft' | 'open' | 'mine' | 'all';

/**
 * The scopes this viewer has: the crafter's two first (1j), then their own asks, then everything they can see. A
 * moderator who holds a claimed craft without blueprint:craft still has their bench (v15 showed "For me to craft" to
 * anyone it named), never the open board.
 */
export function requestScopes(can: BlueprintCan, holdsCraft = false): RequestScope[] {
    if (can.craft) return ['craft', 'open', 'mine', 'all'];
    // Without craft or manage the server sends a member their own requests alone (lib/db/blueprints.ts), so All would
    // repeat My requests; it is offered only where it lists more.
    return [...(holdsCraft ? ['craft'] as const : []), 'mine', ...(can.manage ? ['all'] as const : [])];
}

/** A request on this viewer's bench: they are its crafter and it is still moving. */
export const onBench = (r: Pick<BlueprintRequest, 'crafterId' | 'status'>, meId: number | null): boolean =>
    meId !== null && r.crafterId === meId && r.status !== 'completed' && r.status !== 'cancelled';

/**
 * Live when the page's relay reaches this viewer: a member on the staff channel (any of its join permissions) who
 * holds blueprint:view, the gate DataCore asks before it relays `blueprint_update`. Everyone else reads "As of".
 */
export function blueprintsLive(isClient: boolean, has: (perm: string) => boolean, staffJoinPerms: readonly string[]): boolean {
    return !isClient && has('blueprint:view') && staffJoinPerms.some((p) => has(p));
}

/** The registry's second line: the owner, and their handle only where it says something the name does not. */
export function ownerLine(name: string | null | undefined, handle: string | null | undefined): string {
    const n = (name ?? '').trim() || 'A member';
    const h = (handle ?? '').trim();
    const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    return h && squash(h) !== squash(n) ? `${n} · ${h}` : n;
}

export function inScope(r: BlueprintRequest, scope: RequestScope, meId: number | null): boolean {
    if (scope === 'craft') return r.crafterId === meId && r.status !== 'completed' && r.status !== 'cancelled';
    if (scope === 'open') return r.status === 'open' && r.requesterId !== meId;
    if (scope === 'mine') return r.requesterId === meId;
    return true;
}

/** Still moving: a request that is not completed or cancelled. */
export const isLive = (r: Pick<BlueprintRequest, 'status'>): boolean => r.status !== 'completed' && r.status !== 'cancelled';

export type CraftAct = 'claim' | 'release' | 'ready' | 'delivered' | 'received' | 'cancel';

/** The acts this viewer has on this request, primary first (the server checks each again). */
export function craftActs(r: BlueprintRequest, meId: number | null, can: BlueprintCan): CraftAct[] {
    const requester = r.requesterId === meId;
    const crafter = r.crafterId !== null && r.crafterId === meId;
    const acts: CraftAct[] = [];
    if (r.status === 'open' && can.craft && !requester) acts.push('claim');
    if (r.status === 'claimed' && crafter && can.craft) acts.push('ready');
    if (r.status === 'ready' && crafter && can.craft) acts.push('delivered');
    if (r.status === 'delivered' && requester && can.request) acts.push('received');
    if (r.status === 'claimed' && ((crafter && can.craft) || can.moderateRelease)) acts.push('release');
    if (isLive(r) && ((requester && can.request) || can.moderateCancel)) acts.push('cancel');
    return acts;
}

export const ACT_LABEL: Record<CraftAct, string> = {
    claim: 'Claim it', release: 'Release it', ready: 'Mark ready', delivered: 'Mark delivered', received: 'Confirm received', cancel: 'Cancel',
};
export const ACT_RPC: Record<CraftAct, string> = {
    claim: 'blueprint:claim_request',
    release: 'blueprint:release_request',
    ready: 'blueprint:mark_ready',
    delivered: 'blueprint:mark_delivered',
    received: 'blueprint:confirm_received',
    cancel: 'blueprint:cancel_request',
};

const DAY = 86_400_000;
function ago(iso: string | null | undefined, now: number): string | null {
    if (!iso) return null;
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return null;
    const d = Math.max(0, Math.floor((now - t) / DAY));
    return d === 0 ? 'today' : d === 1 ? '1 day ago' : `${d.toLocaleString('en-GB')} days ago`;
}

/** The card's right-hand line (1j): "Claimed by you 5 days ago" · "For D. Okonkwo" · "Posted 3 days ago". */
export function craftWhen(r: BlueprintRequest, meId: number | null, now: number): string {
    const mine = r.crafterId !== null && r.crafterId === meId;
    if (r.status === 'claimed') return `Claimed ${mine ? 'by you ' : ''}${ago(r.claimedAt, now) ?? ''}`.trim();
    if (r.status === 'ready') return `Ready ${ago(r.readyAt, now) ?? ''}`.trim();
    if (r.status === 'delivered') return `Delivered ${ago(r.deliveredAt, now) ?? ''}`.trim();
    if (r.status === 'completed') return `Completed ${ago(r.completedAt, now) ?? ''}`.trim();
    if (r.status === 'cancelled') return `Cancelled ${ago(r.cancelledAt, now) ?? ''}`.trim();
    return `Posted ${ago(r.createdAt, now) ?? ''}`.trim();
}

/** Who the craft is for, and who is making it, from where the viewer stands. */
export function craftParties(r: BlueprintRequest, meId: number | null): { forWhom: string; maker: string | null } {
    const forWhom = r.requesterId === meId ? 'you' : r.requester?.name ?? 'a member';
    const maker = r.crafterId === null ? null : r.crafterId === meId ? 'you' : r.crafter?.name ?? 'a member';
    return { forWhom, maker };
}

/** The head band's figure for a scope (the page's focal point): how many, in words. */
export function scopeHeadline(scope: RequestScope, rows: readonly BlueprintRequest[]): { n: number; words: string } {
    const live = rows.filter(isLive);
    if (scope === 'craft') return { n: live.length, words: live.length === 1 ? 'craft on your bench' : 'crafts on your bench' };
    if (scope === 'open') return { n: live.length, words: live.length === 1 ? 'request waiting for a crafter' : 'requests waiting for a crafter' };
    if (scope === 'mine') return { n: live.length, words: live.length === 1 ? 'of your requests in progress' : 'of your requests in progress' };
    return { n: live.length, words: live.length === 1 ? 'request in progress' : 'requests in progress' };
}

/** Whole aUEC typed in the offer field (digits only); empty is no offer. */
export function offerInput(raw: string): number | null {
    const t = raw.replace(/[^0-9]/g, '');
    return t === '' ? null : Number(t);
}

/** The server's largest page of craft requests (lib/db/blueprints.ts MAX_LIST): a list that fills it is said as a floor. */
export const REQUEST_LIST_CAP = 200;
