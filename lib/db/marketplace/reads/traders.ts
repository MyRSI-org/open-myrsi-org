// =============================================================================
// Who a seller or trader is to the viewer, and their record summary
// =============================================================================
// A member of the viewer's org is a member id (MemberChip); the viewer's org is `own`; another org is its face; a member
// of another org is the guest label (lib/guestLabel.ts), never a name, an avatar or a user id. The record is 036's
// marketplace_trader_record for ONE member or ONE org, never both, read by a small guard: a figure that is not a whole
// count throws, never reads as 0. Strict throughout.

import { supabase, handleSupabaseError } from '../../common.js';
import { facesOf } from '../../alliances/reads/partners.js';
import { readGuestLabels } from '../../guestLabels.js';
import { guestLabelOf } from '../../../guestLabel.js';
import type { TraderFace, TraderRecordSummary } from '../../../marketplaceReads.js';

/** A seller or trader as a row names it: a member (id) or an org, in the org it belongs to. */
export interface TraderRef {
    orgId: string;
    /** The member, or null for the org itself. */
    memberId: number | null;
    isOrg: boolean;
}

const keyOf = (r: TraderRef): string => (r.isOrg ? `org:${r.orgId}` : `member:${r.orgId}:${r.memberId ?? 'none'}`);

/** Each trader's face for a viewer in `viewerOrgId`, keyed by `faceKey`. Strict: a failed read throws. */
export async function facesFor(viewerOrgId: string, refs: readonly TraderRef[]): Promise<Map<string, TraderFace>> {
    if (!viewerOrgId) throw new Error('facesFor: organizationId is required');
    const out = new Map<string, TraderFace>();
    const foreignOrgs = new Set<string>();
    const guests: Array<{ userId: number; orgId: string }> = [];
    for (const r of refs) {
        if (r.orgId === viewerOrgId) {
            out.set(keyOf(r), r.isOrg ? { kind: 'org', own: true } : { kind: 'member', memberId: r.memberId });
        } else if (r.isOrg) {
            foreignOrgs.add(r.orgId);
        } else {
            foreignOrgs.add(r.orgId); // a guest whose row is gone still carries the org's code
            if (r.memberId !== null) guests.push({ userId: r.memberId, orgId: r.orgId });
        }
    }
    if (foreignOrgs.size === 0) return out;
    const [faces, labels] = await Promise.all([facesOf([...foreignOrgs]), readGuestLabels(viewerOrgId, guests)]);
    for (const r of refs) {
        if (r.orgId === viewerOrgId) continue;
        const face = faces.get(r.orgId);
        if (r.isOrg) {
            out.set(keyOf(r), { kind: 'org', own: false, orgId: r.orgId, name: face?.name ?? '', code: face?.code ?? '' });
        } else {
            const label = r.memberId !== null ? labels.get(r.memberId) : undefined;
            out.set(keyOf(r), { kind: 'guest', label: label ?? guestLabelOf({}, face?.code ?? '') });
        }
    }
    return out;
}

export const faceKey = keyOf;

/** One trader's face (see facesFor). */
export async function faceOf(viewerOrgId: string, ref: TraderRef): Promise<TraderFace> {
    const face = (await facesFor(viewerOrgId, [ref])).get(keyOf(ref));
    if (!face) throw new Error('faceOf: the trader could not be named');
    return face;
}

// ── The record summary ───────────────────────────────────────────────────────

const count = (v: unknown, what: string): number => {
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
    throw new Error(`The trading record could not be read (${what})`);
};
const figure = (v: unknown, what: string): number | null => {
    if (v === null || v === undefined) return null;
    const n = typeof v === 'string' ? Number(v) : v;
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) return n;
    throw new Error(`The trading record could not be read (${what})`);
};

/** 036's jsonb, checked key by key. */
export function traderSummaryOf(raw: unknown): TraderRecordSummary {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The trading record could not be read');
    const r = raw as Record<string, unknown>;
    const ratings = count(r.ratings, 'ratings');
    const mean = figure(r.mean_stars, 'mean');
    return {
        rating: { mean: ratings === 0 ? null : mean, count: ratings },
        completed: count(r.completed, 'completed'),
        delivered: { delivered: count(r.delivered_as_seller, 'delivered'), accepted: count(r.accepted_as_seller, 'accepted') },
        reply: { medianSeconds: figure(r.median_reply_seconds, 'reply'), count: count(r.replies, 'replies') },
        cancelled: count(r.cancelled, 'cancelled'),
    };
}

/** One member's record or one org's, never both. A failed read throws. */
export async function readTraderSummary(subject: { memberId: number } | { orgId: string }): Promise<TraderRecordSummary> {
    const args = 'memberId' in subject
        ? { p_member: subject.memberId, p_org: null, p_now: new Date().toISOString() }
        : { p_member: null, p_org: subject.orgId, p_now: new Date().toISOString() };
    const { data, error } = await supabase.rpc('marketplace_trader_record', args);
    handleSupabaseError({ error, message: 'Failed to read the trading record' });
    return traderSummaryOf(data);
}
