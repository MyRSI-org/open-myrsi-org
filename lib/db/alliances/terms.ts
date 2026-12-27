// =============================================================================
// terms
// =============================================================================
// A term one org (alliance_terms.organization_id: the grantor and the proposer) gives a partner inside an Active ALLIANCE.
// Only between allies; only what the app keeps is offered (WIRED_TERMS' `available`, lib/alliances.ts: a term whose keeper
// has not landed is never offered, nor one whose module is off in the grantor's org, nor, for a MUTUAL kind, in either);
// a written term (1 to 140 characters, never cut) is a promise between people and always on offer between allies.
//   - proposeTerm (alliance:sign; a written term also through alliance:manage's propose_written_term): every client id
//     asserted first (the partner by our Active pair with them, the ONE 404 or NOT_ALLIES off Alliance; a scope's pages and
//     stockrooms in OUR org, the grantor's, a SecurityDenial; a wiki-pages scope also only pages the signer may read at the
//     lower of their level and a limit no higher than it, none of a caveat that does not travel: pageScope.ts, the
//     picker's own predicate), then the offer, then one open term per grantor, alliance and kind (written aside). Owed to
//     the RECEIVING org's signers (alliance_terms, in their tenant).
//   - acceptTerm (sign): the receiving org, claim-first on `proposed`. A MUTUAL kind writes the acceptor's own grant back,
//     in its own tenant, by its own act (our own proposal of the same kind, if any, goes in force; else a new row).
//   - declineTerm (sign): the receiving org, claim-first on `proposed`.
//   - dropTerm (sign), at once: a grantor drops its own grant (a mutual kind only its own row); either party drops a
//     written term; our own proposal dropped is withdrawn. A term whose keeper has not landed is neither shown nor
//     droppable (TERM_NOT_OFFERED).
//   - withdrawWrittenTerm (alliance:manage): our own written proposal, withdrawn.
//   - endAllianceTerms: an alliance that ends or leaves Alliance ends every proposed or in-force term and resolves the
//     owed rows in each receiving org (lib/db/alliances.ts calls it).
//   - Kit on request off (its grant dropped or ended) withdraws the partner's asks still open in the grantor's
//     queue (lib/db/warehouseOwed.ts closeOrgAsks).
//   - Joint operations off between two orgs (that end, or either `joint_ops` half dropped) withdraws every joint-op invite
//     still pending between them, either way (withdrawPendingJointInvites); a joined op runs to its close.
//   - startJointOps: an alliance that starts (a request accepted as one, or an ask agreed to) runs joint operations both
//     ways, each org's own grant in force (lib/db/alliances.ts calls it).
// The intelligence exchange rides on the sharing agreement: proposing or accepting one needs each granting org's own
// agreement live (NO_AGREEMENT); our half is not dropped while our agreement is live (withdrawing sharing ends the
// exchange both ways: sharing.ts calls endAllianceTerms for the kind). Each act goes on BOTH timelines (diplomatic_events
// has no term word: `alliance_type_changed`, Alliance to Alliance, with `terms` in the payload) and is signalled id-only
// to both orgs (alliance_update, kind `terms`). An Active Alliance only, a term whose keeper has not landed never in
// force.

import { randomUUID } from 'node:crypto';
import { supabase, handleSupabaseError, broadcastToOrg, getOrgFeatures } from '../common.js';
import { SecurityDenial, RenderableDenial } from '../../errors.js';
import { requireUuid } from '../../pgrest.js';
import { moduleOn } from '../../modules.js';
import { logDiplomaticEvent } from '../diplomacy.js';
import { chunksOf } from '../exactReads.js';
import { log as baseLog } from '../../log.js';
import {
    SHARING_CEILING_MAX, SHARING_CEILING_MIN, TERM_BODY_MAX, TERM_BODY_MIN, TERM_KINDS, WIRED_TERMS,
    type TermContext, type TermFeature, type TermKind, type TermState, type WiredTerm, type WiredTermKind,
} from '../../alliances.js';
import type { AllianceTermRow, OrgAllianceRow } from '../../alliances/types.js';
import { allianceRefusal } from './requests.js';
import { orgWithheldFrom } from './reads/partners.js';
import type { IntelReaderSource } from '../../intelReader.js';
import { closeOrgAsks } from '../warehouseOwed.js';
import { assertScopePagesReadable, assertSignerMayGrantPages, SCOPE_PAGES_WORDS } from './pageScope.js';
import { ALLIANCE_CLOSED, byActor, oweTerms, resolveTermsOwed } from './notices.js';

const log = baseLog.child({ module: 'db.alliances.terms' });

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** The most pages or stockrooms one term names. */
export const TERM_SCOPE_MAX = 50;

/** The refusals in words this module adds to ALLIANCE_WORDS' codes: the input ones (thrown as words) and two states. */
export const TERMS_WORDS = {
    KIND: 'Choose a term from the list.',
    BODY: `A written term is ${TERM_BODY_MIN} to ${TERM_BODY_MAX} characters.`,
    BODY_WIRED: 'Only written terms have text.',
    SCOPE_SHAPE: 'Only wiki page and kit terms have a scope.',
    SCOPE_EMPTY: 'Select at least one page or stockroom.',
    SCOPE_MAX: `Up to ${TERM_SCOPE_MAX} pages or stockrooms per term.`,
    CEILING: 'The classification limit is a clearance level from 0 to 10.',
    SCOPE_NOT_OURS: "Select only your org's stockrooms.",
    SCOPE_PAGES: SCOPE_PAGES_WORDS,
} as const;
const TERM_STATE_WORDS = {
    TERM_OPEN: { status: 409, words: 'That term is already proposed or in force.' },
    TERM_NOT_YOURS: { status: 409, words: 'Only the org that grants a term can drop it.' },
    EXCHANGE_BY_SHARING: { status: 409, words: 'The intelligence exchange ends when sharing is withdrawn.' },
} as const;

function termRefusal(organizationId: string, code: keyof typeof TERM_STATE_WORDS, fields: Record<string, string | number>): RenderableDenial {
    const spec = TERM_STATE_WORDS[code];
    return new RenderableDenial(spec.words, {
        auditEvent: 'alliance.write.refused', outcome: 'refused', clientCode: code, httpStatus: spec.status,
        fields: { organizationId, ...fields },
    });
}

// ── The registry's keepers ───────────────────────────────────────────────────

const entryOf = (kind: WiredTermKind): WiredTerm => {
    const found = WIRED_TERMS.find((t) => t.kind === kind);
    if (!found) throw new Error(`terms: no registry entry for ${kind}`);
    return found;
};
const isWired = (kind: TermKind): kind is WiredTermKind => kind !== 'written';

/** The app keeps this kind at all (its keeper has landed): offered with every module on. Written terms are always kept. */
export function termKept(kind: TermKind): boolean {
    return !isWired(kind) || entryOf(kind).available({ featureOn: () => true });
}

/** No module on: the context of an org whose switches could not be read (fail closed: no term that needs a module is offered). */
const NOTHING_ON: TermContext = Object.freeze({ featureOn: (): boolean => false });

/** An org's modules as the registry reads them (lib/modules.ts moduleOn, the registry's defaults). A failed read is off. */
export async function termContextOf(organizationId: string): Promise<TermContext> {
    if (!organizationId) throw new Error('termContextOf: organizationId is required');
    const features = await getOrgFeatures(organizationId);
    if (!features) return NOTHING_ON;
    const blob = features as unknown as Record<string, { enabled?: boolean } | undefined>;
    return { featureOn: (feature: TermFeature): boolean => moduleOn(blob, feature) };
}

/** Offered from a grantor to a partner: kept and its module on in the grantor's org, and in the partner's for a MUTUAL kind
 *  (accepting one grants it back). A written term is always offered. */
export function termOffered(kind: TermKind, grantor: TermContext, partner: TermContext): boolean {
    if (!isWired(kind)) return true;
    const entry = entryOf(kind);
    return entry.available(grantor) && (!entry.mutual || entry.available(partner));
}

// ── Input ────────────────────────────────────────────────────────────────────

export interface TermScope {
    readonly pageIds?: string[];
    readonly ceiling?: number;
    readonly stockroomIds?: number[];
}

/** A written term's words: trimmed, 1 to 140, refused in words and never cut. */
function cleanBody(kind: TermKind, raw: unknown): string | null {
    if (!isWired(kind)) {
        if (typeof raw !== 'string') throw new Error(TERMS_WORDS.BODY);
        const body = raw.trim();
        if (body.length < TERM_BODY_MIN || body.length > TERM_BODY_MAX) throw new Error(TERMS_WORDS.BODY);
        return body;
    }
    if (raw !== undefined && raw !== null) throw new Error(TERMS_WORDS.BODY_WIRED);
    return null;
}

/** The scope a client sent, rebuilt from its allowlist: pages and a limit for wiki pages, stockrooms for kit on request,
 *  nothing for any other term. Ids are shape-checked here (a malformed one is not ours: a SecurityDenial) and asserted
 *  in the grantor's org by assertScopeInOrg before anything is written. */
function cleanScope(organizationId: string, kind: TermKind, raw: unknown): TermScope {
    const wantsScope = kind === 'wiki_pages' || kind === 'kit_on_request';
    if (raw === undefined || raw === null) {
        if (wantsScope) throw new Error(TERMS_WORDS.SCOPE_EMPTY);
        return {};
    }
    if (!wantsScope || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(TERMS_WORDS.SCOPE_SHAPE);
    const src = raw as Record<string, unknown>;
    const notOurs = (words: string = TERMS_WORDS.SCOPE_NOT_OURS): SecurityDenial => new SecurityDenial(words, {
        auditEvent: 'authz.cross_org.denied', fields: { fn: 'proposeTerm', organizationId },
    });
    const list = (v: unknown): unknown[] => {
        if (!Array.isArray(v)) throw new Error(TERMS_WORDS.SCOPE_SHAPE);
        if (v.length === 0) throw new Error(TERMS_WORDS.SCOPE_EMPTY);
        if (v.length > TERM_SCOPE_MAX) throw new Error(TERMS_WORDS.SCOPE_MAX);
        return v;
    };
    if (kind === 'wiki_pages') {
        if (src.stockroomIds !== undefined) throw new Error(TERMS_WORDS.SCOPE_SHAPE);
        const pageIds = [...new Set(list(src.pageIds).map((id) => {
            try { return requireUuid(id, 'pageId'); } catch { throw notOurs(TERMS_WORDS.SCOPE_PAGES); }
        }))];
        const c = src.ceiling;
        if (typeof c !== 'number' || !Number.isSafeInteger(c) || c < SHARING_CEILING_MIN || c > SHARING_CEILING_MAX) throw new Error(TERMS_WORDS.CEILING);
        return { pageIds, ceiling: c };
    }
    if (src.pageIds !== undefined || src.ceiling !== undefined) throw new Error(TERMS_WORDS.SCOPE_SHAPE);
    const stockroomIds = [...new Set(list(src.stockroomIds).map((id) => {
        if (!isId(id)) throw notOurs();
        return id;
    }))];
    return { stockroomIds };
}

/** Boundary 5: a scope names only the GRANTOR's own pages and stockrooms. Every id is read in `organizationId`; a miss is a
 *  SecurityDenial (audited cross-org) before anything is written, a page's in the words a page the signer may not read gets
 *  (pageScope.ts). A failed read throws. */
export async function assertScopeInOrg(organizationId: string, scope: TermScope): Promise<void> {
    if (!organizationId) throw new Error('assertScopeInOrg: organizationId is required');
    const deny = (field: string): SecurityDenial => new SecurityDenial(field === 'pageIds' ? TERMS_WORDS.SCOPE_PAGES : TERMS_WORDS.SCOPE_NOT_OURS, {
        auditEvent: 'authz.cross_org.denied', fields: { fn: 'proposeTerm', organizationId, field },
    });
    if (scope.pageIds && scope.pageIds.length > 0) {
        const { data, error } = await supabase.from('wiki_pages').select('id')
            .eq('organization_id', organizationId).in('id', scope.pageIds).limit(scope.pageIds.length);
        handleSupabaseError({ error, message: 'Failed to read the pages' });
        const found = new Set(((data ?? []) as Array<{ id: string }>).map((r) => r.id));
        if (scope.pageIds.some((id) => !found.has(id))) throw deny('pageIds');
    }
    if (scope.stockroomIds && scope.stockroomIds.length > 0) {
        const { data, error } = await supabase.from('quartermaster_locations').select('id')
            .eq('organization_id', organizationId).in('id', scope.stockroomIds).limit(scope.stockroomIds.length);
        handleSupabaseError({ error, message: 'Failed to read the stockrooms' });
        const found = new Set(((data ?? []) as Array<{ id: number }>).map((r) => Number(r.id)));
        if (scope.stockroomIds.some((id) => !found.has(id))) throw deny('stockroomIds');
    }
}

// ── The pair ─────────────────────────────────────────────────────────────────

type PairRow = Pick<OrgAllianceRow, 'id' | 'org_a_id' | 'org_b_id' | 'type' | 'status'>;
const PAIR_COLS = 'id, org_a_id, org_b_id, type, status';

/** The live (Active) relationship between two orgs, or null. A failed read throws. */
async function readActivePair(orgId: string, partner: string): Promise<PairRow | null> {
    const [a, b] = orgId < partner ? [orgId, partner] : [partner, orgId];
    const { data, error } = await supabase.from('org_alliances').select(PAIR_COLS)
        .eq('org_a_id', a).eq('org_b_id', b).eq('status', 'Active').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the alliance' });
    return (data as PairRow | null) ?? null;
}

/** The two orgs are an Active ALLIANCE today. Strict: a failed read throws. */
export async function allianceLives(orgId: string, partner: string): Promise<boolean> {
    if (!orgId || !partner) throw new Error('allianceLives: organizationId is required (both orgs)');
    if (orgId === partner) return false;
    const pair = await readActivePair(orgId, partner);
    return !!pair && pair.type === 'Alliance';
}

/**
 * allianceLives for several orgs at once (a list of joint operations, one host each): those of `partners` that are an Active
 * ALLIANCE of `orgId` today. The pair is stored ordered, so the partners after us and the partners before us are each one
 * `in()` (one read where they are all on one side), never a read an org. Strict: a failed read throws.
 */
export async function alliesLiveAmong(orgId: string, partners: Iterable<string>): Promise<Set<string>> {
    if (!orgId) throw new Error('alliesLiveAmong: organizationId is required');
    const asked = [...new Set(partners)].filter((p) => !!p && p !== orgId);
    const side = async (ids: readonly string[], ours: 'org_a_id' | 'org_b_id', theirs: 'org_a_id' | 'org_b_id'): Promise<string[]> => {
        const live: string[] = [];
        for (const chunk of chunksOf(ids)) {
            const { data, error } = await supabase.from('org_alliances').select(PAIR_COLS)
                .eq(ours, orgId).in(theirs, chunk).eq('status', 'Active').eq('type', 'Alliance').limit(chunk.length);
            handleSupabaseError({ error, message: 'Failed to read the alliance' });
            for (const r of (data ?? []) as PairRow[]) live.push(r[theirs]);
        }
        return live;
    };
    const [after, before] = await Promise.all([
        side(asked.filter((p) => orgId < p), 'org_a_id', 'org_b_id'),
        side(asked.filter((p) => p < orgId), 'org_b_id', 'org_a_id'),
    ]);
    return new Set([...after, ...before]);
}

/**
 * The partner from the wire, asserted by our Active pair with them: none (another org's pair, a request, an ended one, no
 * org) is the ONE 404; a Neutral or Rival standing is NOT_ALLIES (terms are only for allies). An org withheld from the
 * proposer (none is the narrowest reader) is the 404 whatever its standing, its sight read before the pair whatever the
 * pair holds, so a withheld ally and a stranger cost the same reads.
 */
async function readAlliedPartner(orgId: string, partnerOrgId: unknown, viewer: IntelReaderSource | null | undefined): Promise<{ pair: PairRow; partner: string }> {
    if (typeof partnerOrgId !== 'string' || partnerOrgId === orgId) throw allianceRefusal(orgId, 'RECORD_GONE', {});
    let partner: string;
    try { partner = requireUuid(partnerOrgId, 'partnerOrgId'); } catch { throw allianceRefusal(orgId, 'RECORD_GONE', {}); }
    const withheld = await orgWithheldFrom(orgId, viewer, partner);
    const pair = await readActivePair(orgId, partner);
    if (!pair || withheld) throw allianceRefusal(orgId, 'RECORD_GONE', { partnerOrgId: partner });
    if (pair.type !== 'Alliance') throw allianceRefusal(orgId, 'NOT_ALLIES', { allianceId: pair.id });
    return { pair, partner };
}

/** The pair a term sits on is still an Active Alliance (read again after a write opened a term). */
async function stillAllied(allianceId: string): Promise<boolean> {
    const { data, error } = await supabase.from('org_alliances').select('id')
        .eq('id', allianceId).eq('status', 'Active').eq('type', 'Alliance').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the alliance' });
    return !!data;
}

/** The org's own sharing agreement on that alliance is live (signed). A failed read throws. */
async function agreementLive(orgId: string, allianceId: string): Promise<boolean> {
    const { data, error } = await supabase.from('alliance_sharing').select('id')
        .eq('organization_id', orgId).eq('alliance_id', allianceId).eq('state', 'live').limit(1);
    handleSupabaseError({ error, message: 'Failed to read the sharing agreement' });
    return ((data ?? []) as unknown[]).length > 0;
}

/** Every Active ALLIANCE the org is a party to, ascending by id, paged to an empty page. A failed read throws. */
export async function activeAlliancePairs(organizationId: string): Promise<PairRow[]> {
    if (!organizationId) throw new Error('activeAlliancePairs: organizationId is required');
    const org = requireUuid(organizationId, 'organizationId');
    const pairs: PairRow[] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= 40) throw new Error('activeAlliancePairs: the alliance listing did not end');
        let q = supabase.from('org_alliances').select(PAIR_COLS)
            .or(`org_a_id.eq.${org},org_b_id.eq.${org}`).eq('status', 'Active').eq('type', 'Alliance');
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(500);
        handleSupabaseError({ error, message: 'Failed to read the alliances' });
        const rows = (data ?? []) as PairRow[];
        if (rows.length === 0) return pairs;
        pairs.push(...rows);
        cursor = rows[rows.length - 1].id;
    }
}

// ── The term ─────────────────────────────────────────────────────────────────

type TermRow = Pick<AllianceTermRow, 'id' | 'organization_id' | 'alliance_id' | 'partner_org_id' | 'kind' | 'state' | 'inherited'>;
const TERM_COLS = 'id, organization_id, alliance_id, partner_org_id, kind, state, inherited';

/**
 * Our reading of `partner` is Avoid (nothing widens what they receive; sharing.ts holds the same rule for the agreement,
 * pages.ts for the wiki-pages term). Read here, not imported, because sharing.ts imports this file. A failed read
 * throws.
 */
export async function ourReadingIsAvoid(orgId: string, partner: string): Promise<boolean> {
    const { data, error } = await supabase.from('diplomatic_health_ratings').select('reading')
        .eq('organization_id', orgId).eq('target_org_id', partner).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read our reading' });
    return (data as { reading?: string | null } | null)?.reading === 'avoid';
}

/** Both timelines and both channels, id-only. The actor is named on the acting org's own line only. */
async function told(orgId: string, partner: string, allianceId: string, terms: string, termId: string, kind: TermKind, actorUserId: number | null): Promise<void> {
    const payload = { fromType: 'Alliance', toType: 'Alliance', terms, termId, kind, changedBy: orgId };
    await logDiplomaticEvent(orgId, partner, 'alliance_type_changed', actorUserId, payload);
    await logDiplomaticEvent(partner, orgId, 'alliance_type_changed', null, payload);
    await broadcastToOrg(orgId, 'alliance_update', { allianceId, kind: 'terms' });
    await broadcastToOrg(partner, 'alliance_update', { allianceId, kind: 'terms' });
}

export interface TermResult { termId: string; allianceId: string; partnerOrgId: string; kind: TermKind; state: TermState }

/** Our open (proposed or in force) row of a kind on the alliance, or null. */
async function ourOpenTerm(orgId: string, allianceId: string, kind: TermKind): Promise<TermRow | null> {
    const { data, error } = await supabase.from('alliance_terms').select(TERM_COLS)
        .eq('organization_id', orgId).eq('alliance_id', allianceId).eq('kind', kind).in('state', ['proposed', 'in_force'])
        .limit(1);
    handleSupabaseError({ error, message: 'Failed to read the terms' });
    return ((data ?? []) as TermRow[])[0] ?? null;
}

/**
 * Propose a term to `partnerOrgId` (alliance:propose_term { partnerOrgId, kind, scope?, body? }; a written one also through
 * alliance:propose_written_term). See the file comment for the order of the checks; nothing is written before all of them
 * pass. The proposer is the session's member.
 */
export async function proposeTerm(
    organizationId: string,
    input: { partnerOrgId: unknown; kind: unknown; scope?: unknown; body?: unknown },
    actorUserId?: number | null,
    viewer?: IntelReaderSource | null,
): Promise<TermResult> {
    if (!organizationId) throw new Error('proposeTerm: organizationId is required');
    const orgId = requireUuid(organizationId, 'organizationId');
    if (!isId(actorUserId)) throw new Error('proposeTerm: a member is required');
    if (typeof input.kind !== 'string' || !(TERM_KINDS as readonly string[]).includes(input.kind)) throw new Error(TERMS_WORDS.KIND);
    const kind = input.kind as TermKind;
    const body = cleanBody(kind, input.body);
    const scope = cleanScope(orgId, kind, input.scope);

    const { pair, partner } = await readAlliedPartner(orgId, input.partnerOrgId, viewer);
    // A kept term grants them something, so none is offered while we read them as Avoid (a written term keeps nothing and
    // stays open).
    if (kind !== 'written' && await ourReadingIsAvoid(orgId, partner)) throw allianceRefusal(orgId, 'READING_AVOID', { partnerOrgId: partner });
    // Boundary 5: a wiki-pages scope is the picker's own predicate, held here. The signer holds wiki:view and the limit is
    // no higher than their own level (no read yet); then every page is ours; then every page is one they may read at the
    // lower of their level and the limit, none bearing a caveat that does not travel. Another org's page and one they may
    // not read get the same words.
    if (kind === 'wiki_pages') assertSignerMayGrantPages(orgId, viewer, scope.ceiling ?? -1);
    await assertScopeInOrg(orgId, scope);
    if (kind === 'wiki_pages') await assertScopePagesReadable(orgId, viewer, scope.pageIds ?? [], scope.ceiling ?? -1);
    if (!termOffered(kind, await termContextOf(orgId), await termContextOf(partner))) {
        throw allianceRefusal(orgId, termKept(kind) ? 'TERM_MODULE_OFF' : 'TERM_NOT_OFFERED', { allianceId: pair.id });
    }
    if (kind === 'intel_exchange' && !await agreementLive(orgId, pair.id)) throw allianceRefusal(orgId, 'NO_AGREEMENT', { allianceId: pair.id });
    if (kind !== 'written' && await ourOpenTerm(orgId, pair.id, kind)) throw termRefusal(orgId, 'TERM_OPEN', { allianceId: pair.id });

    const termId = randomUUID();
    const now = new Date().toISOString();
    const { error } = await supabase.from('alliance_terms').insert({
        id: termId,
        organization_id: orgId,
        alliance_id: pair.id,
        partner_org_id: partner,
        kind,
        body,
        ceiling: kind === 'wiki_pages' ? (scope.ceiling ?? null) : null,
        state: 'proposed',
        inherited: false,
        proposed_by: actorUserId,
        proposed_at: now,
    });
    const code = (error as { code?: string } | null)?.code;
    if (code === '23505') throw termRefusal(orgId, 'TERM_OPEN', { allianceId: pair.id });
    // The party guard's liveness refusal: the alliance ended between our read and the write.
    if (code === '23514') throw allianceRefusal(orgId, 'RECORD_GONE', { allianceId: pair.id });
    handleSupabaseError({ error, message: 'Failed to propose the term' });

    try {
        await writeScope(orgId, termId, scope);
    } catch (err) {
        const { error: undoErr } = await supabase.from('alliance_terms').delete().eq('id', termId).eq('organization_id', orgId);
        if (undoErr) log.error('a term whose scope failed was not removed', { organizationId: orgId, termId, code: undoErr.code });
        throw err;
    }
    // The owed rows are written FIRST, then the term and the pair are read again. An end (a dissolve, a reclassify off
    // Alliance, for the exchange a withdrawn agreement) or an answer that changed this term before the read below found no
    // owed rows yet, so they close here (system:closed); one that lands after it finds them and closes them itself. No
    // order leaves owed work on a term nobody can answer.
    await oweTerms(partner, { termId, allianceId: pair.id, fromOrgId: orgId });
    const state = await termStateOf(orgId, termId);
    if (state !== 'proposed') await resolveTermsOwed(partner, termId, ALLIANCE_CLOSED);
    // A reclassify or an end that landed after our read ended every term it saw, which was not yet this one.
    if (!await stillAllied(pair.id)) {
        await endAllianceTerms(pair.id, pair.org_a_id, pair.org_b_id, orgId, actorUserId);
        throw allianceRefusal(orgId, 'NOT_ALLIES', { allianceId: pair.id });
    }
    if (state === null || state === 'ended') {
        throw allianceRefusal(orgId, kind === 'intel_exchange' ? 'NO_AGREEMENT' : 'RECORD_GONE', { allianceId: pair.id });
    }

    await told(orgId, partner, pair.id, 'proposed', termId, kind, actorUserId);
    return { termId, allianceId: pair.id, partnerOrgId: partner, kind, state };
}

/** The state of our own term now (null when it is gone). A failed read throws. */
async function termStateOf(orgId: string, termId: string): Promise<TermState | null> {
    const { data, error } = await supabase.from('alliance_terms').select('state').eq('id', termId).eq('organization_id', orgId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the term' });
    return (data as { state: TermState } | null)?.state ?? null;
}

/** The scope's rows, in the grantor's tenant, keyed by the org pair onto its own pages and stockrooms. */
async function writeScope(orgId: string, termId: string, scope: TermScope): Promise<void> {
    if (scope.pageIds && scope.pageIds.length > 0) {
        const { error } = await supabase.from('alliance_term_pages')
            .insert(scope.pageIds.map((pageId) => ({ organization_id: orgId, term_id: termId, page_id: pageId })));
        handleSupabaseError({ error, message: 'Failed to name the pages' });
    }
    if (scope.stockroomIds && scope.stockroomIds.length > 0) {
        const { error } = await supabase.from('alliance_term_stockrooms')
            .insert(scope.stockroomIds.map((locationId) => ({ organization_id: orgId, term_id: termId, location_id: locationId })));
        handleSupabaseError({ error, message: 'Failed to name the stockrooms' });
    }
}

// ── The end ──────────────────────────────────────────────────────────────────

/**
 * An alliance that ends (dissolve) or leaves Alliance (a reclassify) ends every term still proposed or in force, both
 * sides, and closes each proposal's owed rows in its receiving org: named to the actor where that org is the actor's,
 * else `system:closed`. With `kind`, only that kind's. Joint operations ending (every kind, or `joint_ops`) withdraws the
 * joint-op invites still pending between the two orgs. Best-effort (logged, never thrown): termInForce already needs an
 * Active Alliance.
 */
export async function endAllianceTerms(allianceId: string, orgAId: string, orgBId: string, actingOrgId: string, actorUserId?: number | null, kind?: WiredTermKind): Promise<number> {
    if (!kind || kind === 'joint_ops') await withdrawPendingJointInvites(orgAId, orgBId);
    try {
        let q = supabase.from('alliance_terms').update({ state: 'ended' })
            .eq('alliance_id', allianceId).in('organization_id', [orgAId, orgBId]).in('state', ['proposed', 'in_force']);
        if (kind) q = q.eq('kind', kind);
        const { data, error } = await q.select('id, organization_id, partner_org_id, kind');
        if (error) {
            log.error('an ended alliance left its terms open', { allianceId, code: error.code });
            return 0;
        }
        const ended = (data ?? []) as Array<{ id: string; organization_id: string; partner_org_id: string; kind: TermKind }>;
        for (const t of ended) {
            await resolveTermsOwed(t.partner_org_id, t.id, t.partner_org_id === actingOrgId ? byActor(actorUserId) : ALLIANCE_CLOSED);
            // A kit term ended withdraws the partner's asks still open in the grantor's queue.
            if (t.kind === 'kit_on_request') {
                await closeOrgAsks(t.organization_id, { termId: t.id }, t.organization_id === actingOrgId ? byActor(actorUserId) : ALLIANCE_CLOSED);
            }
        }
        return ended.length;
    } catch (err) {
        log.error('an ended alliance\'s terms were not settled', { allianceId, err });
        return 0;
    }
}

/** Pending invites read per page (the hosts' `.in()` that follows takes at most 100 ids). */
const JOINT_INVITE_PAGE = 100;

/**
 * Joint operations off between two orgs (the alliance ended or left Alliance, or either side dropped its `joint_ops` half):
 * every joint-op invite still PENDING between them, either way (an op one hosts with the other invited), is withdrawn:
 * deleted, and signalled id-only (`operation_update`) to both orgs, so the ex-partner's managers are sent no more of the
 * host's invite card, nor any later edit to it (such an invite is never joined). A JOINED op (`accepted`) is not touched:
 * it runs to its close. Paged to its end. Best-effort (logged, never thrown), like the end it follows: the answer to a link
 * it missed is refused anyway (lib/db/ops.ts acceptOperationInvite).
 */
async function withdrawPendingJointInvites(orgAId: string, orgBId: string): Promise<void> {
    try {
        for (const [hostOrgId, inviteeOrgId] of [[orgAId, orgBId], [orgBId, orgAId]] as const) {
            let cursor: number | null = null;
            for (let page = 0; ; page++) {
                if (page >= 400) throw new Error('withdrawPendingJointInvites: the listing did not end');
                let q = supabase.from('operation_allied_orgs').select('id, operation_id')
                    .eq('organization_id', inviteeOrgId).eq('accepted', false);
                if (cursor !== null) q = q.gt('id', cursor);
                const { data, error } = await q.order('id', { ascending: true }).limit(JOINT_INVITE_PAGE);
                handleSupabaseError({ error, message: 'Failed to read the joint operation invites' });
                const links = (data ?? []) as Array<{ id: number; operation_id: string }>;
                if (links.length === 0) break;
                cursor = links[links.length - 1].id;
                const { data: hosted, error: hostedErr } = await supabase.from('operations').select('id')
                    .eq('organization_id', hostOrgId).in('id', [...new Set(links.map((l) => l.operation_id))]).limit(JOINT_INVITE_PAGE);
                handleSupabaseError({ error: hostedErr, message: 'Failed to read the joint operations' });
                const theirs = new Set(((hosted ?? []) as Array<{ id: string }>).map((o) => o.id));
                const dead = links.filter((l) => theirs.has(l.operation_id)).map((l) => l.id);
                if (dead.length === 0) continue;
                const { data: gone, error: goneErr } = await supabase.from('operation_allied_orgs').delete()
                    .in('id', dead).eq('organization_id', inviteeOrgId).eq('accepted', false).select('operation_id');
                handleSupabaseError({ error: goneErr, message: 'Failed to withdraw the joint operation invites' });
                for (const r of (gone ?? []) as Array<{ operation_id: string }>) {
                    broadcastToOrg(hostOrgId, 'operation_update', { operationId: r.operation_id });
                    broadcastToOrg(inviteeOrgId, 'operation_update', { operationId: r.operation_id });
                }
            }
        }
    } catch (err) {
        log.error('joint operations ended with invites still pending between the two orgs', { orgAId, orgBId, err });
    }
}

/**
 * The ids of every term `grantorOrgId` proposed to `partnerOrgId` still waiting, keyset-paged to an empty page. A failed
 * read throws.
 */
export async function proposedTermIdsFrom(grantorOrgId: string, partnerOrgId: string): Promise<string[]> {
    if (!grantorOrgId || !partnerOrgId) throw new Error('proposedTermIdsFrom: organizationId is required (both orgs)');
    const out: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= 40) throw new Error('proposedTermIdsFrom: the listing did not end');
        let q = supabase.from('alliance_terms').select('id')
            .eq('organization_id', grantorOrgId).eq('partner_org_id', partnerOrgId).eq('state', 'proposed');
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(500);
        handleSupabaseError({ error, message: 'Failed to read the terms' });
        const rows = (data ?? []) as Array<{ id: string }>;
        if (rows.length === 0) return out;
        out.push(...rows.map((r) => r.id));
        cursor = rows[rows.length - 1].id;
    }
}


/**
 * `grantorOrgId` gives `granteeOrgId` this term today: the pair an Active ALLIANCE, the grantor's row on it in force, and
 * the kind one the app keeps. A strict reader: a failed read throws.
 */
export async function termInForce(grantorOrgId: string, granteeOrgId: string, kind: WiredTermKind): Promise<boolean> {
    if (!grantorOrgId || !granteeOrgId) throw new Error('termInForce: organizationId is required (both orgs)');
    return (await termInForceId(grantorOrgId, granteeOrgId, kind)) !== null;
}

/**
 * termInForce's answer as the term itself: the grantor's in-force row and its alliance, else null. Strict: a failed
 * read throws.
 */
export async function termInForceId(grantorOrgId: string, granteeOrgId: string, kind: WiredTermKind): Promise<{ termId: string; allianceId: string } | null> {
    if (!grantorOrgId || !granteeOrgId) throw new Error('termInForceId: organizationId is required (both orgs)');
    if (grantorOrgId === granteeOrgId || !termKept(kind)) return null;
    const pair = await readActivePair(grantorOrgId, granteeOrgId);
    if (!pair || pair.type !== 'Alliance') return null;
    const { data, error } = await supabase.from('alliance_terms').select('id')
        .eq('organization_id', grantorOrgId).eq('partner_org_id', granteeOrgId).eq('alliance_id', pair.id)
        .eq('kind', kind).eq('state', 'in_force').limit(1);
    handleSupabaseError({ error, message: 'Failed to read the terms' });
    const row = ((data ?? []) as Array<{ id: string }>)[0];
    return row ? { termId: row.id, allianceId: pair.id } : null;
}

/**
 * Every partner `organizationId` holds this term with today, ascending: `granted` the ones WE give it to, `received` the
 * ones that give it to US. Each inside an Active ALLIANCE, a kind the app keeps. Strict: every read pages to its end and a
 * failed read throws (never a confident empty).
 */
export async function partnersWithTerm(organizationId: string, kind: WiredTermKind, direction: 'granted' | 'received'): Promise<string[]> {
    if (!organizationId) throw new Error('partnersWithTerm: organizationId is required');
    if (!termKept(kind)) return [];
    return termPartnersOn(organizationId, kind, direction, (await activeAlliancePairs(organizationId)).map((p) => p.id));
}

/**
 * partnersWithTerm in both directions at once, each list as it answers it: our pairs are read once and the two term reads run
 * together. Who holds a term BOTH ways is the two lists' common part (joint operations: ops.ts, the partners read, events).
 */
export async function partnersWithTermBoth(organizationId: string, kind: WiredTermKind): Promise<{ granted: string[]; received: string[] }> {
    if (!organizationId) throw new Error('partnersWithTermBoth: organizationId is required');
    if (!termKept(kind)) return { granted: [], received: [] };
    const pairs = (await activeAlliancePairs(organizationId)).map((p) => p.id);
    const [granted, received] = await Promise.all([
        termPartnersOn(organizationId, kind, 'granted', pairs),
        termPartnersOn(organizationId, kind, 'received', pairs),
    ]);
    return { granted, received };
}

/** The partners holding this term with us on these alliances (ours, Active), ascending. A failed read throws. */
async function termPartnersOn(organizationId: string, kind: WiredTermKind, direction: 'granted' | 'received', pairs: readonly string[]): Promise<string[]> {
    const partners = new Set<string>();
    for (const chunk of chunksOf(pairs)) {
        const ours = direction === 'granted' ? 'organization_id' : 'partner_org_id';
        const { data, error } = await supabase.from('alliance_terms').select('organization_id, partner_org_id')
            .eq(ours, organizationId).eq('kind', kind).eq('state', 'in_force').in('alliance_id', chunk).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read the terms' });
        for (const r of (data ?? []) as Array<{ organization_id: string; partner_org_id: string }>) {
            partners.add(direction === 'granted' ? r.partner_org_id : r.organization_id);
        }
    }
    partners.delete(organizationId);
    return [...partners].sort();
}
