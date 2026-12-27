/**
 * Intelligence: what every Intelligence writer shares. The refusals (in words, never an opaque 500), the text rules
 * (refused past their bound, never cut), the in-org asserts a client-supplied id passes before it is written, the source
 * tiers a record or advisory is weighed and hidden by, and the two id-only realtime signals.
 *
 * Kept OUT of the lib/db.ts barrel (the readers' lane owns it): the actions import these modules directly.
 */

import { supabase, broadcastToOrg } from './common.js';
import { RenderableDenial } from '../errors.js';
import { assertIdsInOrg } from './assertIds.js';
import { stripHtml, stripHtmlSingleLine } from '../textSanitize.js';
import type { IntelSourceTier } from '../intelVocab.js';
import { INTEL_SOURCE_TIERS } from '../intelVocab.js';
import { log as baseLog } from '../log.js';

export const log = baseLog.child({ module: 'db.intelWrites' });

// ── Refusals ────────────────────────────────────────────────────────────────────────────────────

/** A refusal the member reads (400 malformed, 409 a state that moved, 403 a power they lack). */
export function intelRefusal(words: string, clientCode: string, httpStatus: 400 | 403 | 409 | 429, fields: Record<string, unknown> = {}): RenderableDenial {
    return new RenderableDenial(words, { auditEvent: 'intel.write.refused', outcome: 'refused', clientCode, httpStatus, fields });
}

/** ONE 404 per kind: missing, another org's, and one the caller cannot read all read the same (no oracle). */
export const INTEL_GONE_WORDS = Object.freeze({
    subject: 'That file is no longer available.',
    record: 'That record is no longer available.',
    advisory: 'That advisory is no longer available.',
    bulletin: 'That bulletin is no longer available.',
    task: 'That task is no longer available.',
    question: 'That question is no longer available.',
    eyes: 'That request is no longer available.',
    source: 'That source is not available.',
});
export type IntelGoneKind = keyof typeof INTEL_GONE_WORDS;

export function intelGone(kind: IntelGoneKind, fields: Record<string, unknown> = {}): RenderableDenial {
    return new RenderableDenial(INTEL_GONE_WORDS[kind], {
        auditEvent: 'intel.write.not_available', outcome: 'refused', clientCode: `${kind.toUpperCase()}_GONE`, httpStatus: 404, fields,
    });
}

/** Is this bulletin a copy of another org's: an ally's (its source org), or a feed's import (no author, its feed's label)? */
export const bulletinFromAnotherOrg = (b: { source_organization_id: string | null; source_organization_name: string | null; created_by_id: number | null }): boolean =>
    b.source_organization_id !== null || (b.created_by_id === null && b.source_organization_name !== null);

// ── Text: refused past its bound, never cut ─────────────────────────────────────────────────────

const codePoints = (s: string): number => [...s].length;

/**
 * A single line (a handle, a title, a reason): tags and control characters stripped, whitespace collapsed, trimmed.
 * Empty and `required` is refused with `missing`; longer than `max` code points is refused (never cut).
 */
export function lineOf(raw: unknown, max: number, words: { missing: string; tooLong: string; code: string }, required = true): string | null {
    const s = typeof raw === 'string' ? stripHtmlSingleLine(raw, Number.MAX_SAFE_INTEGER) : '';
    if (!s) {
        if (required) throw intelRefusal(words.missing, words.code, 400);
        return null;
    }
    if (codePoints(s) > max) throw intelRefusal(words.tooLong, words.code, 400, { max });
    return s;
}

/** Several lines (what happened, a body, a note): as lineOf, newlines kept. */
export function textOf(raw: unknown, max: number, words: { missing: string; tooLong: string; code: string }, required = true): string | null {
    const s = typeof raw === 'string' ? stripHtml(raw, Number.MAX_SAFE_INTEGER) : '';
    if (!s) {
        if (required) throw intelRefusal(words.missing, words.code, 400);
        return null;
    }
    if (codePoints(s) > max) throw intelRefusal(words.tooLong, words.code, 400, { max });
    return s;
}

/** A uuid the client named, or a 400 in words (a malformed id names nothing). */
export function uuidOf(raw: unknown, words: string, code: string): string {
    if (typeof raw !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
        throw intelRefusal(words, code, 400);
    }
    return raw.toLowerCase();
}

/** An ISO instant the client named, or null when absent; anything else is refused. */
export function instantOf(raw: unknown, words: string, code: string): string | null {
    if (raw === undefined || raw === null || raw === '') return null;
    const t = typeof raw === 'string' ? Date.parse(raw) : NaN;
    if (!Number.isFinite(t)) throw intelRefusal(words, code, 400);
    return new Date(t).toISOString();
}

// ── In-org asserts ──────────────────────

/** The most caveats one record, advisory or bulletin names, counted as sent before any read (the Wiki's own bound). */
export const INTEL_CAVEATS_MAX = 100;

/** Limiting markers, every one this org's (a foreign or malformed id is a SecurityDenial, nothing written). */
export async function markersInOrg(organizationId: string, ids: unknown, fn: string): Promise<number[]> {
    if (ids === undefined || ids === null) return [];
    if (!Array.isArray(ids)) throw intelRefusal('Caveats are a list.', 'BAD_CAVEATS', 400);
    if (ids.length > INTEL_CAVEATS_MAX) throw intelRefusal(`Choose up to ${INTEL_CAVEATS_MAX} caveats.`, 'BAD_CAVEATS', 400);
    return assertIdsInOrg('security_limiting_markers', ids, organizationId, {
        fn, message: 'One or more caveats are not valid for this organisation.', field: 'markerId',
    });
}

/**
 * A catalogue place (platform_locations, the platform's own list: no org). A pattern only trips on a keyed
 * place, so a place is a key; a key the catalogue does not have is refused in words, never left to the FK.
 */
export async function placeKeyOf(raw: unknown): Promise<number | null> {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) throw intelRefusal('That place is not in the catalogue.', 'PLACE_UNKNOWN', 400);
    const { data, error } = await supabase.from('platform_locations').select('id').eq('id', raw).maybeSingle();
    if (error) throw error;
    if (!data) throw intelRefusal('That place is not in the catalogue.', 'PLACE_UNKNOWN', 400);
    return raw;
}

// ── Sources: the tier a partner's record or advisory is weighed by ──────────────────────

export interface SourceTiers {
    /** intel_source_tiers by partner org id. */
    readonly byPartner: ReadonlyMap<string, IntelSourceTier>;
    /** intel_source_tiers by feed id (a feed with no partner org). */
    readonly byFeed: ReadonlyMap<string, IntelSourceTier>;
    /** trusted_intel_feeds.partner_organization_id, by feed id. */
    readonly feedPartner: ReadonlyMap<string, string | null>;
}

const TIER_ROW_CAP = 1000;

/** This org's tiers and feeds. Org-scoped; a failed read throws (nothing is weighed on a guess). */
export async function readSourceTiers(organizationId: string): Promise<SourceTiers> {
    if (!organizationId) throw new Error('readSourceTiers: organizationId is required');
    const [tiers, feeds] = await Promise.all([
        supabase.from('intel_source_tiers').select('partner_organization_id, feed_id, tier')
            .eq('organization_id', organizationId).order('id', { ascending: true }).limit(TIER_ROW_CAP),
        supabase.from('trusted_intel_feeds').select('id, partner_organization_id')
            .eq('organization_id', organizationId).order('id', { ascending: true }).limit(TIER_ROW_CAP),
    ]);
    if (tiers.error) throw tiers.error;
    if (feeds.error) throw feeds.error;
    if ((tiers.data?.length ?? 0) >= TIER_ROW_CAP || (feeds.data?.length ?? 0) >= TIER_ROW_CAP) {
        throw new Error('readSourceTiers: more sources than one read holds');
    }
    const byPartner = new Map<string, IntelSourceTier>();
    const byFeed = new Map<string, IntelSourceTier>();
    for (const t of (tiers.data ?? []) as Array<{ partner_organization_id: string | null; feed_id: string | null; tier: string }>) {
        if (!(INTEL_SOURCE_TIERS as readonly string[]).includes(t.tier)) continue;
        if (t.partner_organization_id) byPartner.set(t.partner_organization_id, t.tier as IntelSourceTier);
        else if (t.feed_id) byFeed.set(t.feed_id, t.tier as IntelSourceTier);
    }
    const feedPartner = new Map<string, string | null>();
    for (const f of (feeds.data ?? []) as Array<{ id: string; partner_organization_id: string | null }>) feedPartner.set(f.id, f.partner_organization_id);
    return { byPartner, byFeed, feedPartner };
}

/**
 * A partner's item: its source key and its tier. A record naming its source org is that org's; a feed naming a partner org
 * is that org's; else the feed's own. No tier row reads as null (the engine weighs it as review: nothing).
 */
export function sourceOf(tiers: SourceTiers, item: { sourceOrganizationId: string | null; sourceFeedId: string | null }): { key: string | null; tier: IntelSourceTier | null } {
    const partner = item.sourceOrganizationId ?? (item.sourceFeedId ? tiers.feedPartner.get(item.sourceFeedId) ?? null : null);
    if (partner) return { key: `org:${partner}`, tier: tiers.byPartner.get(partner) ?? null };
    if (item.sourceFeedId) return { key: `feed:${item.sourceFeedId}`, tier: tiers.byFeed.get(item.sourceFeedId) ?? null };
    return { key: null, tier: null };
}

// ── Realtime: id-only, on the staff channel (lib/db/common.ts STAFF_EVENTS) ─────────────────────

/** `intel_update`: broadcastToOrg sends it naming no subject (lib/intelRealtime.ts shapeIntelBroadcast). Never awaited by a caller's success. */
export function broadcastSubject(organizationId: string, subjectId: string | null): void {
    void broadcastToOrg(organizationId, 'intel_update', subjectId ? { subjectId } : {}).catch((err: unknown) => log.warn('intel_update not sent', { organizationId, err }));
}

/**
 * An unrestricted bulletin (level 0, no caveats): the only kind that announces its arrival to every intel:view socket. A
 * classified or caveated one is told to those who clear it, on the bell (lib/db/intelNotices.ts noticeBulletin).
 */
export const bulletinUnrestricted = (level: number | null | undefined, markers: readonly number[] | null | undefined): boolean =>
    Math.max(0, Math.floor(Number(level) || 0)) === 0 && (markers?.length ?? 0) === 0;

/**
 * `bulletin_update { bulletinId }`, plus `deleted: true` for a delete and `type: 'new_bulletin'` for the raise of an
 * UNRESTRICTED bulletin alone (the client's toast reaches every intel:view socket: bulletinUnrestricted). Never the author
 * or any content: a classified bulletin's author is not every staff socket's business.
 */
export function broadcastBulletin(organizationId: string, bulletinId: string, extra: { deleted?: true; type?: 'new_bulletin' } = {}): void {
    void broadcastToOrg(organizationId, 'bulletin_update', { bulletinId, ...extra }).catch((err: unknown) => log.warn('bulletin_update not sent', { organizationId, err }));
}

// ── The AI read's store ────────────────────────────────────────────

/**
 * Drop the AI reads of these subjects. Called before AND after a record on one of them changes its level or caveats, or is
 * deleted (one, in bulk, or by the console purge): a read drew on the record as it WAS, and its stored basis
 * (`used_max_level`, `used_markers`) no longer covers it, so the read goes rather than reaching a reader below what it now
 * holds. A failed drop throws; before the write that means nothing is written, so a retry reaches the drop again. The drop
 * after the write is dropAiReadsAfterWrite.
 */
export async function dropAiReads(organizationId: string, subjectIds: ReadonlyArray<string | null | undefined>): Promise<void> {
    if (!organizationId) throw new Error('dropAiReads: organizationId is required');
    const ids = [...new Set(subjectIds.filter((s): s is string => typeof s === 'string' && s !== ''))];
    if (ids.length === 0) return;
    const { error } = await supabase.from('intel_ai_reads').delete().eq('organization_id', organizationId).in('subject_id', ids);
    if (error) throw error;
}

/**
 * The drop after the record's write has committed. A failure is logged and the act carries on: its owed rows, questions,
 * notices, recompute and audit still run, where a throw here would stop them half done and leave the retry refused (the
 * record has already moved). The read stays covered by the drop before the write and by the generator's check after its
 * sealed store.
 */
export async function dropAiReadsAfterWrite(organizationId: string, subjectIds: ReadonlyArray<string | null | undefined>): Promise<void> {
    try {
        await dropAiReads(organizationId, subjectIds);
    } catch (err) {
        log.error('intel: the AI reads of a changed record were not dropped after its write', { organizationId, err });
    }
}
