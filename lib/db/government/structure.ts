
import { supabase, handleSupabaseError, safeFetch } from '../common.js';
import { SecurityDenial, RenderableDenial } from '../../errors.js';
import { MAX_REORDER, normalizeOrder, runChunked, REORDER_CONCURRENCY } from '../reorder.js';
import { assertIdsInOrg } from '../assertIds.js';
import { assertWroteRow, auditId, recordGoneDenial } from '../recordGone.js';
import { throwIfNameTaken } from '../nameTaken.js';
import { sanitizeTiptapJson } from '../../tiptapValidate.js';
import { normalizeDocMediaForStorage, assertDocImageCap, GOVERNMENT_MEDIA } from '../../orgMediaDocs.js';
import {
    GovernmentConfig,
    GovernmentBranch,
    GovernmentPosition,
    GovernmentPositionHolder,
} from '../../../types.js';
import { officeGrantProblems, isNeverOfficeGrantable, OFFICE_GRANT_MAX } from '../../officeGrants.js';
import { isRetiredPermission } from '../../retiredPermissions.js';
import { namesActorRoleLacks, type DelegationActor } from '../officeDelegation.js';
import { GOV_GONE_WORDS } from '../../governmentReads.js';
import { chamberLayoutsOf, governmentsConfigOf } from '../../governmentSwitch.js';
import {
    USER_HYDRATE,
    broadcastGovernmentUpdate,
    toGovernmentConfig,
    toGovernmentBranch,
    toGovernmentPosition,
    toGovernmentPositionHolder,
    GOV_HOLDER_COLS,
    assertCanChangeApexHolder,
    assertMaySeatWithGrants,
    throwIfSeatRule,
    liveSeatFilter,
    fanOutOfficeHolders,
    fanOutSeatChanges,
    log,
    type GovActor,
    type VacateReason,
} from './internal.js';
import { GOVERNMENT_TYPE_LABELS } from '../../governmentTemplates.js';
import { getElectionsState } from './elections.js';
import { releaseBillVotesOf, releaseBillVotesOfOffice } from './notices.js';
import { releaseBenchSeatsOf, releaseBenchSeatsOfOffice } from './justice/bench.js';
import { assertGovDocSize, assertGovText } from './textLimits.js';

// Explicit column lists (no wildcard selects). The flat mappers read every column of their base table, so these are
// the minimal sets. `tabs` (022) rides the bundle, so a stored section set hides the sections it leaves out
// (lib/moduleNav.ts governmentTabsOf; null is all six).
const GOV_CONFIG_COLS = 'id, organization_id, government_type, name, description, constitution_content, created_at, updated_at, tabs, justice_mode, justice_hears_removal';
const GOV_BRANCH_COLS = 'id, organization_id, name, branch_type, description, sort_order, icon, created_at';
const GOV_POSITION_COLS = 'id, organization_id, branch_id, name, description, fill_method, term_length_days, max_holders, icon, sort_order, permissions_granted, can_propose_legislation, can_vote_legislation, can_veto_legislation, can_call_elections, created_at, can_issue_orders, can_judge';
// GOV_HOLDER_COLS now lives in internal.ts (shared with appointPositionHolder).

// ---------------------------------------------------------------------------
// State aggregation (query subset)
// ---------------------------------------------------------------------------

/**
 * The `government` subset. `viewerUserId` is the caller: it answers "have I voted?" on the
 * elections in Voting (the bell's "Cast your vote" fallback trusts it). Office holders are the
 * LIVE seats only: a seat past its recorded term end is not listed, whether or not the clock has
 * recorded the lapse yet.
 *
 * The bundle carries only what a screen still reads from it; the switch, the config (the shell's name, sections and the
 * constitution), the live branches, offices and seats (the issuer rule, the dialogs' office lists, the console), and the
 * elections (the header's count and the bell's fallback). Bills and motions left it: every page reads its own strict
 * subset, and the header's two counts are the floor's head counts (api/query.ts, `governmentFloor`).
 */
export async function getGovernmentState(organizationId?: string, viewerUserId?: number) {
    if (!organizationId) {
        return {
            governmentsConfig: { enabled: false },
            governmentConfig: null,
            governmentBranches: [],
            governmentPositions: [],
            governmentPositionHolders: [],
            governmentElections: [],
        };
    }

    const nowIso = new Date().toISOString();
    // The elections ride beside the five structure reads: none of the five ever rejects (safeFetch, and the settings read
    // answers its own failure), so the elections were always read after them; started here they are the same statements a
    // round trip sooner. Catch-wrapped, never rejects, as before.
    const electionsRead = getElectionsState(organizationId, viewerUserId).catch(() => []);
    const [configResult, branchesResult, positionsResult, holdersResult, featureToggleResult] = await Promise.all([
        safeFetch(
            supabase.from('government_configs').select(GOV_CONFIG_COLS).eq('organization_id', organizationId).maybeSingle(),
            null, 'government_configs'
        ),
        // An abolished branch or office (archived by a restructure or a delete of something used) is history, not
        // structure: the v15 bodies list only the live ones (the shape is unchanged).
        safeFetch(
            supabase.from('government_branches').select(GOV_BRANCH_COLS).eq('organization_id', organizationId).is('archived_at', null).order('sort_order'),
            [], 'government_branches'
        ),
        safeFetch(
            supabase.from('government_positions').select(GOV_POSITION_COLS).eq('organization_id', organizationId).is('archived_at', null).order('sort_order'),
            [], 'government_positions'
        ),
        safeFetch(
            liveSeatFilter(supabase.from('government_position_holders').select(`
                ${GOV_HOLDER_COLS},
                user:users!government_position_holders_user_id_fkey(${USER_HYDRATE}),
                appointed_by:users!government_position_holders_appointed_by_id_fkey(${USER_HYDRATE})
            `).eq('organization_id', organizationId), nowIso),
            [], 'government_position_holders'
        ),
        // Read strictly: a failed read is said as unread (the layouts null, "Couldn't read"), never "none chosen".
        supabase.from('settings').select('value').eq('organization_id', organizationId).eq('key', 'governmentsConfig').maybeSingle()
            .then(({ data, error }) => {
                if (!error) return { row: data as { value?: unknown } | null, read: true };
                log.warn('government bundle: the settings row could not be read', { organizationId, code: error.code });
                return { row: null, read: false };
            }),
    ]);

    const branches = Array.isArray(branchesResult) ? branchesResult.map(toGovernmentBranch) : [];
    const positions = Array.isArray(positionsResult) ? positionsResult.map(toGovernmentPosition) : [];
    const holders = Array.isArray(holdersResult) ? (holdersResult as unknown as Parameters<typeof toGovernmentPositionHolder>[0][]).map(toGovernmentPositionHolder) : [];

    // Hydrate positions with their current holders
    const holdersByPosition = new Map<number, GovernmentPositionHolder[]>();
    for (const h of holders) {
        const arr = holdersByPosition.get(h.positionId) || [];
        arr.push(h);
        holdersByPosition.set(h.positionId, arr);
    }
    for (const pos of positions) {
        pos.currentHolders = holdersByPosition.get(pos.id) || [];
    }

    // Hydrate branches with their positions
    const positionsByBranch = new Map<number, GovernmentPosition[]>();
    for (const pos of positions) {
        if (pos.branchId) {
            const arr = positionsByBranch.get(pos.branchId) || [];
            arr.push(pos);
            positionsByBranch.set(pos.branchId, arr);
        }
    }
    for (const branch of branches) {
        branch.positions = positionsByBranch.get(branch.id) || [];
    }

    const elections = await electionsRead;

    const featureToggle = featureToggleResult.row;
    return {
        // Exactly { enabled }: a row stored with extra keys before the writer's allowlist never rides this read.
        governmentsConfig: governmentsConfigOf(featureToggle?.value),
        // The government chamber: each chamber's layout, from the same row; this subset is gov:view's alone. null: the
        // row could not be read (the console says Couldn't read; a chamber draws as hemicycle meanwhile).
        governmentChamberLayouts: featureToggleResult.read
            ? chamberLayoutsOf((featureToggle?.value as { chamberLayouts?: unknown } | null | undefined)?.chamberLayouts)
            : null,
        governmentConfig: configResult ? toGovernmentConfig(configResult) : null,
        governmentBranches: branches,
        governmentPositions: positions,
        governmentPositionHolders: holders,
        governmentElections: elections,
    };
}

// ---------------------------------------------------------------------------
// Government Config CRUD
// ---------------------------------------------------------------------------

/** The government's six sections (022's tabs CHECK); a stored set of all six is written as NULL (all six). */
export const GOVERNMENT_TAB_KEYS: readonly string[] = Object.freeze(['overview', 'elections', 'legislation', 'motions', 'orders', 'constitution']);
export const GOVERNMENT_TABS_WORDS = 'Choose at least one section to show.';

/**
 * A client's section set: null (all six), or one to six known keys, in the module's order. Anything else is refused. The
 * Overview is always shown (the module lands on it), so a set without it gains it, as the console's switches draw it.
 */
function cleanGovernmentTabs(raw: unknown, organizationId: string): string[] | null {
    if (raw === null) return null;
    const picked = Array.isArray(raw) ? raw : null;
    const known = picked !== null && picked.length > 0 && picked.every((t) => typeof t === 'string' && GOVERNMENT_TAB_KEYS.includes(t));
    const set = known ? GOVERNMENT_TAB_KEYS.filter((k) => k === 'overview' || (picked as string[]).includes(k)) : [];
    if (!known || set.length === 0) {
        throw new RenderableDenial(GOVERNMENT_TABS_WORDS, {
            auditEvent: 'government.config.refused', outcome: 'refused', clientCode: 'BAD_TABS', httpStatus: 400,
            fields: { organizationId },
        });
    }
    return set.length === GOVERNMENT_TAB_KEYS.length ? null : set;
}

/** The bounds Setup's form holds, held again here: past them a save is refused in words, never cut. */
export const GOVERNMENT_NAME_MAX = 100;
export const GOVERNMENT_DESCRIPTION_MAX = 1000;
export const GOVERNMENT_NAME_WORDS = `The government's name is ${GOVERNMENT_NAME_MAX} characters at most.`;
export const GOVERNMENT_DESCRIPTION_WORDS = 'The description is 1,000 characters at most.';
export const GOVERNMENT_TYPE_WORDS = 'Choose one of the listed types of government.';

const configRefusal = (words: string, clientCode: string, organizationId: string) => new RenderableDenial(words, {
    auditEvent: 'government.config.refused', outcome: 'refused', clientCode, httpStatus: 400, fields: { organizationId },
});

/**
 * gov:upsert_config. A government that does not exist yet is created, with the defaults for what was not sent. `tabs` is
 * the sections the government shows (null: all six). The name and the description are held to the form's bounds and the
 * type to a known word (the founding list's and every v15 one) or the government's own stored type (an older one is kept);
 * anything else is a 400 in words with nothing written.
 */
export async function upsertGovernmentConfig(config: Partial<GovernmentConfig>, organizationId: string): Promise<GovernmentConfig | null> {
    if (!organizationId) throw new Error('upsertGovernmentConfig: organizationId is required');
    const c: Partial<GovernmentConfig> = config && typeof config === 'object' ? config : {};
    const sent = (key: keyof GovernmentConfig) => Object.prototype.hasOwnProperty.call(c, key) && c[key] !== undefined;
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    let typeSent: string | null = null;
    if (sent('governmentType')) {
        if (c.governmentType && typeof c.governmentType !== 'string') throw configRefusal(GOVERNMENT_TYPE_WORDS, 'BAD_GOVERNMENT_TYPE', organizationId);
        typeSent = (c.governmentType as string | undefined) || 'custom';
        patch.government_type = typeSent;
    }
    if (sent('name')) {
        const name = typeof c.name === 'string' ? c.name.trim() : '';
        if (name.length > GOVERNMENT_NAME_MAX) throw configRefusal(GOVERNMENT_NAME_WORDS, 'NAME_TOO_LONG', organizationId);
        patch.name = name || 'Government';
    }
    if (sent('description')) {
        const description = typeof c.description === 'string' ? c.description.trim() : '';
        if (description.length > GOVERNMENT_DESCRIPTION_MAX) throw configRefusal(GOVERNMENT_DESCRIPTION_WORDS, 'DESCRIPTION_TOO_LONG', organizationId);
        patch.description = description || null;
    }
    if (sent('constitutionContent')) {
        // #14: constitution is edited via the WikiEditor (Tiptap JSON); sanitize on save to
        // drop disallowed nodes/marks + unsafe URLs, then normalise native-upload media to
        // KEYS (dropping any foreign-org refs) and cap the image count.
        const safeConstitution = c.constitutionContent
            ? normalizeDocMediaForStorage(organizationId, sanitizeTiptapJson(c.constitutionContent, 'wiki'), GOVERNMENT_MEDIA)
            : null;
        assertDocImageCap(safeConstitution);
        assertGovDocSize(organizationId, 'The constitution', safeConstitution);
        patch.constitution_content = safeConstitution;
    }
    if (sent('tabs')) patch.tabs = cleanGovernmentTabs(c.tabs, organizationId);

    const { data: existing, error: readError } = await supabase.from('government_configs')
        .select('id, government_type').eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: readError, message: 'Failed to read government config' });
    // A known word, or the type this government already has (one no list carries any more is kept, never refused on a rename).
    if (typeSent !== null && !Object.prototype.hasOwnProperty.call(GOVERNMENT_TYPE_LABELS, typeSent)
        && typeSent !== (existing as { government_type?: string | null } | null)?.government_type) {
        throw configRefusal(GOVERNMENT_TYPE_WORDS, 'BAD_GOVERNMENT_TYPE', organizationId);
    }
    const { data, error } = existing
        ? await supabase.from('government_configs').update(patch).eq('organization_id', organizationId).select(GOV_CONFIG_COLS).single()
        : await supabase.from('government_configs')
            .insert({ government_type: 'custom', name: 'Government', ...patch, organization_id: organizationId })
            .select(GOV_CONFIG_COLS).single();
    handleSupabaseError({ error, message: 'Failed to upsert government config' });
    broadcastGovernmentUpdate(organizationId, 'structure');
    return data ? toGovernmentConfig(data) : null;
}

export async function updateConstitution(content: unknown, organizationId: string) {
    if (!organizationId) throw new Error('updateConstitution: organizationId is required');
    const safeContent = content ? normalizeDocMediaForStorage(organizationId, sanitizeTiptapJson(content, 'wiki'), GOVERNMENT_MEDIA) : null;
    assertDocImageCap(safeContent);
    assertGovDocSize(organizationId, 'The constitution', safeContent);
    const { error } = await supabase.from('government_configs')
        .update({ constitution_content: safeContent, updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to update constitution' });
    broadcastGovernmentUpdate(organizationId, 'structure');
}

// ---------------------------------------------------------------------------
// Government Branches CRUD
// ---------------------------------------------------------------------------

/**
 * Where a new branch or office goes when the caller names no place: after the last live sibling (the order the structure
 * read draws, the same set the reorder guard compares), in steps of ten. A read that fails throws: a new row is never
 * placed on a guess.
 */
async function appendedSortOrder(organizationId: string, kind: 'branches' | 'offices', branchId: number | null): Promise<number> {
    if (!organizationId) throw new Error('appendedSortOrder: organizationId is required');
    let q = supabase.from(kind === 'branches' ? 'government_branches' : 'government_positions')
        .select('sort_order')
        .eq('organization_id', organizationId)
        .is('archived_at', null);
    if (kind === 'offices') q = branchId !== null ? q.eq('branch_id', branchId) : q.is('branch_id', null);
    const { data, error } = await q.order('sort_order', { ascending: false }).limit(1);
    handleSupabaseError({ error, message: 'Could not read where the new row goes.' });
    const last = Number((data?.[0] as { sort_order?: unknown } | undefined)?.sort_order);
    return (Number.isFinite(last) ? last : 0) + 10;
}

/** A branch's or an office's own words, as its creation and its edit both hold them. `kind` is the branch's type or how the office is filled. */
function assertStructureTexts(organizationId: string, sent: { name?: unknown; description?: unknown; icon?: unknown }, kind: { label: string; value: unknown }): void {
    assertGovText(organizationId, 'structureName', 'The name', sent.name);
    assertGovText(organizationId, 'description', 'The description', sent.description);
    assertGovText(organizationId, 'kind', 'The icon', sent.icon);
    assertGovText(organizationId, 'kind', kind.label, kind.value);
}

/** 022: a live branch's or office's name is used once across the org's Government (an abolished one frees it). */
const BRANCH_NAME_RULE = 'Branch names are used once across the Government.';
const OFFICE_NAME_RULE = 'Office names are used once across the Government.';

const sortOrderSent = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export async function createGovernmentBranch(data: Partial<GovernmentBranch>, organizationId: string): Promise<GovernmentBranch | null> {
    if (!organizationId) throw new Error('createGovernmentBranch: organizationId is required');
    assertStructureTexts(organizationId, data, { label: "The branch's type", value: data.branchType });
    const payload = {
        organization_id: organizationId,
        name: data.name,
        branch_type: data.branchType || 'Custom',
        description: data.description || null,
        // None named: after the last live branch.
        sort_order: sortOrderSent(data.sortOrder) ? data.sortOrder : await appendedSortOrder(organizationId, 'branches', null),
        icon: data.icon || null,
    };
    const { data: result, error } = await supabase.from('government_branches')
        .insert(payload).select(GOV_BRANCH_COLS).single();
    throwIfNameTaken(error, organizationId, 'a branch', data.name, BRANCH_NAME_RULE);
    handleSupabaseError({ error, message: 'Failed to create government branch' });
    broadcastGovernmentUpdate(organizationId, 'structure');
    return result ? toGovernmentBranch(result) : null;
}

export async function updateGovernmentBranch(branchId: number, updates: Partial<GovernmentBranch>, organizationId: string) {
    if (!organizationId) throw new Error('updateGovernmentBranch: organizationId is required');
    assertStructureTexts(organizationId, updates, { label: "The branch's type", value: updates.branchType });
    const dbUpdates: Record<string, unknown> = {};
    if (updates.name !== undefined) dbUpdates.name = updates.name;
    if (updates.branchType !== undefined) dbUpdates.branch_type = updates.branchType;
    if (updates.description !== undefined) dbUpdates.description = updates.description;
    if (updates.sortOrder !== undefined) dbUpdates.sort_order = updates.sortOrder;
    if (updates.icon !== undefined) dbUpdates.icon = updates.icon;

    if (Object.keys(dbUpdates).length === 0) return;

    const { data: wrote, error } = await supabase.from('government_branches')
        .update(dbUpdates).eq('id', branchId).eq('organization_id', organizationId).select('id');
    // Making a branch legislative while a member holds two of its seats is refused in words.
    throwIfSeatRule(error, organizationId, { branchId });
    throwIfNameTaken(error, organizationId, 'a branch', updates.name, BRANCH_NAME_RULE);
    handleSupabaseError({ error, message: 'Failed to update government branch' });
    // Missing or another org's branch: the one 404, nothing signalled.
    assertWroteRow(wrote, organizationId, { branchId: auditId(branchId) });
    broadcastGovernmentUpdate(organizationId, 'structure');
}

/**
 * The stale-list guard on both reorders (drag and keyboard send the same call). The client sends the order it LOADED
 * (`baseIds`) beside the new one; the write lands only when the live (not abolished) siblings in this org are exactly
 * `baseIds` in that order, and `orderedIds` is exactly that same set. Anything else is ONE refusal in words, 409
 * STALE_LIST, with nothing written: a sibling added, abolished or moved in between, a partial list, or an abolished id.
 * A foreign id stays a cross-org denial (asserted first). It is a read then a write, not one transaction (no migration).
 */
export const GOV_REORDER_STALE_WORDS = 'The order changed while you were moving it. It was read again: try the move again.';

function staleGovOrder(organizationId: string, kind: 'branches' | 'offices', branchId: number | null): RenderableDenial {
    return new RenderableDenial(GOV_REORDER_STALE_WORDS, {
        auditEvent: 'government.reorder.stale_refused',
        outcome: 'refused',
        clientCode: 'STALE_LIST',
        httpStatus: 409,
        fields: { organizationId, kind, branchId },
    });
}

/** The live siblings in the order the client lists them: sort order, then id (the structure read's own order). */
async function liveSiblingIds(organizationId: string, kind: 'branches' | 'offices', branchId: number | null): Promise<number[]> {
    let q = supabase.from(kind === 'branches' ? 'government_branches' : 'government_positions')
        .select('id')
        .eq('organization_id', organizationId)
        .is('archived_at', null);
    if (kind === 'offices') q = branchId !== null ? q.eq('branch_id', branchId) : q.is('branch_id', null);
    const { data, error } = await q
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .limit(MAX_REORDER + 1);
    handleSupabaseError({ error, message: 'Could not read the order.' });
    return (data ?? []).map((r) => (r as { id: number }).id);
}

/**
 * Refuse unless the live siblings are exactly `baseIds` in that order and `orderedIds` is exactly that set. `baseIds` is
 * validated as an order (ids only, no repeats); a missing or malformed one is stale, never trusted.
 */
async function assertOrderBase(
    organizationId: string, kind: 'branches' | 'offices', branchId: number | null, orderedIds: readonly number[], rawBase: unknown,
): Promise<void> {
    let base: number[];
    try {
        base = normalizeOrder(rawBase, kind === 'branches' ? 'reorderGovernmentBranches' : 'reorderGovernmentPositions');
    } catch {
        throw staleGovOrder(organizationId, kind, branchId);
    }
    const live = await liveSiblingIds(organizationId, kind, branchId);
    const sameOrder = live.length === base.length && live.every((id, i) => id === base[i]);
    const baseSet = new Set(base);
    const sameSet = orderedIds.length === base.length && orderedIds.every((id) => baseSet.has(id));
    if (!sameOrder || !sameSet) throw staleGovOrder(organizationId, kind, branchId);
}

/**
 * Apply a new order to government branches within an org. Caller passes the full ordered id list and the order it loaded
 * (`baseIds`, the stale-list guard above); we set sort_order = (idx + 1) * 10 so future inserts can slot between two
 * existing rows without a renumber. Mirrors reorderFleetGroups (lib/db/fleet.ts).
 */
export async function reorderGovernmentBranches(orderedIds: unknown, organizationId: string, baseIds?: unknown) {
    if (!organizationId) throw new Error('reorderGovernmentBranches: organizationId is required');
    const ids = normalizeOrder(orderedIds, 'reorderGovernmentBranches');
    // Explicit denial rather than the silent partial reorder an org-scoped UPDATE
    // would produce for a foreign id.
    await assertIdsInOrg('government_branches', ids, organizationId, {
        fn: 'reorderGovernmentBranches',
        message: 'Those branches do not all belong to this organization.',
        field: 'branchId',
    });
    await assertOrderBase(organizationId, 'branches', null, ids, baseIds);
    const results = await runChunked(ids, REORDER_CONCURRENCY, (id, idx) =>
        supabase.from('government_branches')
            .update({ sort_order: (idx + 1) * 10 })
            .eq('id', id)
            .eq('organization_id', organizationId)
    );
    for (const r of results) {
        handleSupabaseError({ error: r.error, message: 'Failed to reorder government branches' });
    }
    broadcastGovernmentUpdate(organizationId, 'structure');
}

// ---------------------------------------------------------------------------
// Government Positions CRUD
// ---------------------------------------------------------------------------

/**
 * The catalogue label for each permission (`permissions.description`, the words the roles
 * editor shows beside its checkbox), in the caller's order. Falls back to the name where the
 * catalogue has no label or cannot be read: this only words a refusal, so a failed read must
 * never turn the refusal into an error.
 */
async function permissionLabels(names: readonly string[]): Promise<string[]> {
    const wanted = names.slice(0, OFFICE_GRANT_MAX);
    const labels = new Map<string, string>();
    const { data, error } = await supabase.from('permissions')
        .select('name, description')
        .in('name', wanted)
        .order('name', { ascending: true })
        .limit(OFFICE_GRANT_MAX);
    if (error) log.warn('permission labels unavailable; naming the permissions instead', { pgCode: error.code });
    for (const r of data ?? []) {
        const label = typeof r.description === 'string' ? r.description.trim() : '';
        if (label) labels.set(r.name, label);
    }
    return wanted.map(n => labels.get(n) ?? n);
}

/** "A", "A or B", "A, B or C". */
const listWords = (words: readonly string[]): string =>
    words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;

/**
 * What a position may name in `permissions_granted`. The shape and the never-office-grantable list
 * (lib/officeGrants.ts), then every name must be a real permission (one bounded read of the global
 * catalogue). Refuses BEFORE any write, in words, as a 4xx RenderableDenial (a plain SecurityDenial
 * would answer 500), naming the offending permissions (a denylisted one by its catalogue label
 * where there is one); a failed catalogue read refuses too. The writers are gov:create_position /
 * gov:update_position, both on gov:admin (fullPermissionMap), so only a government administrator
 * names an office's powers. Returns the list deduplicated, in order, retired names stripped. The
 * legacy console only ever sends `['gov:elected_official']` (retired: stripped) or `[]`.
 */
async function checkOfficeGrants(rawNames: unknown, organizationId: string, positionId: number | null): Promise<string[]> {
    // A retired name (gov:elected_official, which the legacy console still writes on every save) is STRIPPED, never
    // refused, so that console keeps saving until its replacement lands (lib/retiredPermissions.ts).
    const names = Array.isArray(rawNames) ? rawNames.filter((n) => !isRetiredPermission(n)) : rawNames;
    if (officeGrantProblems(names).length > 0) {
        const denied = Array.isArray(names)
            ? [...new Set(names.filter((n): n is string => typeof n === 'string' && isNeverOfficeGrantable(n)))]
            : [];
        throw new RenderableDenial(
            denied.length > 0 ? `A position can't grant ${listWords(await permissionLabels(denied))}.` : 'Those are not valid permissions.',
            {
                auditEvent: 'authz.office_grant.denied',
                clientCode: 'OFFICE_GRANT_REFUSED',
                httpStatus: denied.length > 0 ? 403 : 400,
                fields: { organizationId, positionId, reason: denied.length > 0 ? 'never_grantable' : 'invalid' },
            },
        );
    }
    const list = Array.isArray(names)
        ? [...new Set(names.filter((n): n is string => typeof n === 'string'))]
        : [];
    if (list.length === 0) return [];
    const { data, error } = await supabase.from('permissions')
        .select('name')
        .in('name', list)
        .order('name', { ascending: true })
        .limit(OFFICE_GRANT_MAX);
    handleSupabaseError({ error, message: 'Could not check the permissions.' });
    const known = new Set((data ?? []).map(r => r.name));
    const unknown = list.filter(n => !known.has(n));
    if (unknown.length > 0) {
        throw new RenderableDenial(`Unknown permission${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}.`, {
            auditEvent: 'authz.office_grant.denied',
            clientCode: 'OFFICE_GRANT_REFUSED',
            httpStatus: 400,
            fields: { organizationId, positionId, reason: 'unknown' },
        });
    }
    return list;
}

const positionIdOrNull = (id: unknown): number | null => (typeof id === 'number' && Number.isSafeInteger(id) ? id : null);

/**
 * The delegation rule at the office writer (lib/db/officeDelegation.ts): every name a save ADDS to an office must be one
 * the actor's ROLE holds exactly, unless they hold the org's system Admin role (by id). A name the office already carried
 * (`before`; null when it could not be read, so every name counts as added) and a removal stay open. Refused in words
 * (403) before any write; a role that cannot be read refuses too. Returns the names the save KEEPS that the actor's role
 * lacks: the update lands only while the office still carries them (a name taken off in between is never put back by this
 * save).
 */
async function assertMayNameOnOffice(
    organizationId: string,
    actor: DelegationActor | undefined,
    names: readonly string[],
    before: readonly string[] | null,
    positionId: number | null,
): Promise<string[]> {
    const lacking = await namesActorRoleLacks(organizationId, actor, names);
    if (lacking.length === 0) return [];
    const had = new Set(before ?? []);
    const added = lacking.filter((n) => before === null || !had.has(n));
    if (added.length === 0) return lacking;
    const shown = added.slice(0, 5);
    const more = added.length - shown.length;
    throw new RenderableDenial(
        `You can't give an office a permission your role doesn't have: ${(await permissionLabels(shown)).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
        {
            auditEvent: 'authz.office_grant.denied',
            clientCode: 'OFFICE_GRANT_REFUSED',
            httpStatus: 403,
            fields: { organizationId, positionId, actorUserId: actor?.id ?? null, reason: 'not_held' },
        },
    );
}

/** What a save hears when the office lost a name between its read and its write. */
export const OFFICE_NAMES_MOVED_WORDS = 'The office changed while you saved it. Reload and try again.';

export async function createGovernmentPosition(
    data: Partial<GovernmentPosition>,
    organizationId: string,
    actor?: DelegationActor,
): Promise<GovernmentPosition | null> {
    if (!organizationId) throw new Error('createGovernmentPosition: organizationId is required');
    assertStructureTexts(organizationId, data, { label: 'How the office is filled', value: data.fillMethod });
    const permissionsGranted = await checkOfficeGrants(data.permissionsGranted ?? [], organizationId, null);
    // A new office names only what the actor's role holds (or the system Admin role, by id).
    await assertMayNameOnOffice(organizationId, actor, permissionsGranted, [], null);
    const branchId = data.branchId ? await assertGovBranchInOrg(data.branchId, organizationId, 'createGovernmentPosition') : null;
    const payload = {
        organization_id: organizationId,
        branch_id: branchId,
        name: data.name,
        description: data.description || null,
        fill_method: data.fillMethod || 'Appointed',
        term_length_days: data.termLengthDays || null,
        max_holders: data.maxHolders ?? 1,
        icon: data.icon || null,
        // None named: after the last live office in the branch it goes into.
        sort_order: sortOrderSent(data.sortOrder) ? data.sortOrder : await appendedSortOrder(organizationId, 'offices', branchId),
        permissions_granted: permissionsGranted,
        can_propose_legislation: data.canProposeLegislation ?? false,
        can_vote_legislation: data.canVoteLegislation ?? false,
        can_veto_legislation: data.canVetoLegislation ?? false,
        can_call_elections: data.canCallElections ?? false,
        can_issue_orders: data.canIssueOrders ?? false,
        // A judging office is an apex office (isApexPosition), so only gov:admin seats it.
        can_judge: data.canJudge === true,
    };
    const { data: result, error } = await supabase.from('government_positions')
        .insert(payload).select(GOV_POSITION_COLS).single();
    // A new office goes only into a live branch of this org; the trigger's refusal is said in words (409).
    throwIfSeatRule(error, organizationId, { branchId: payload.branch_id });
    throwIfNameTaken(error, organizationId, 'an office', data.name, OFFICE_NAME_RULE);
    handleSupabaseError({ error, message: 'Failed to create government position' });
    broadcastGovernmentUpdate(organizationId, 'structure', (result as { id?: number } | null)?.id ?? null);
    return result ? toGovernmentPosition(result) : null;
}

export async function updateGovernmentPosition(
    positionId: number,
    updates: Partial<GovernmentPosition>,
    organizationId: string,
    actor?: DelegationActor,
    // The office's named list as the editor LOADED it. With it, a save of `permissionsGranted` lands only while the
    // office still carries exactly that list (a name added or taken off in between is a 409, never silently undone), and
    // only on a live office of this org (missing, foreign or abolished: ONE 404).
    opts: { baseNamed?: unknown } = {},
) {
    if (!organizationId) throw new Error('updateGovernmentPosition: organizationId is required');
    assertStructureTexts(organizationId, updates, { label: 'How the office is filled', value: updates.fillMethod });
    const dbUpdates: Record<string, unknown> = {};
    if (updates.branchId !== undefined) dbUpdates.branch_id = updates.branchId;
    if (updates.name !== undefined) dbUpdates.name = updates.name;
    if (updates.description !== undefined) dbUpdates.description = updates.description;
    if (updates.fillMethod !== undefined) dbUpdates.fill_method = updates.fillMethod;
    if (updates.termLengthDays !== undefined) dbUpdates.term_length_days = updates.termLengthDays;
    if (updates.maxHolders !== undefined) dbUpdates.max_holders = updates.maxHolders;
    if (updates.icon !== undefined) dbUpdates.icon = updates.icon;
    if (updates.sortOrder !== undefined) dbUpdates.sort_order = updates.sortOrder;
    if (updates.permissionsGranted !== undefined) {
        dbUpdates.permissions_granted = await checkOfficeGrants(updates.permissionsGranted, organizationId, positionIdOrNull(positionId));
    }
    if (updates.canProposeLegislation !== undefined) dbUpdates.can_propose_legislation = updates.canProposeLegislation;
    if (updates.canVoteLegislation !== undefined) dbUpdates.can_vote_legislation = updates.canVoteLegislation;
    if (updates.canVetoLegislation !== undefined) dbUpdates.can_veto_legislation = updates.canVetoLegislation;
    if (updates.canCallElections !== undefined) dbUpdates.can_call_elections = updates.canCallElections;
    if (updates.canIssueOrders !== undefined) dbUpdates.can_issue_orders = updates.canIssueOrders;
    if (updates.canJudge !== undefined) dbUpdates.can_judge = updates.canJudge === true;

    if (Object.keys(dbUpdates).length === 0) return;
    // The branch an office moves into is this org's (a client-supplied key, asserted before it is written).
    if (dbUpdates.branch_id != null) dbUpdates.branch_id = await assertGovBranchInOrg(dbUpdates.branch_id, organizationId, 'updateGovernmentPosition');

    const namesMoved = (reason: string) => new RenderableDenial(OFFICE_NAMES_MOVED_WORDS, {
        auditEvent: 'authz.office_grant.denied',
        outcome: 'refused',
        clientCode: 'STALE_PREVIEW',
        httpStatus: 409,
        fields: { organizationId, positionId: positionIdOrNull(positionId), actorUserId: actor?.id ?? null, reason },
    });
    // The list the editor loaded (only with a names save). Retired names give nothing and are never shown, so the
    // comparison leaves them out on both sides.
    const base = 'permissions_granted' in dbUpdates && opts.baseNamed !== undefined ? baseNamesOf(opts.baseNamed, organizationId, positionId) : null;

    // The names the office carried before, so only an edit that MOVES them tells its holders (null: unread, tell). With a
    // base, the office is read strictly and must be a live office of this org.
    const namedBefore = base !== null
        ? await liveOfficeNamesOf(organizationId, positionId)
        : 'permissions_granted' in dbUpdates ? await officeNamesOf(organizationId, positionId) : null;
    if (base !== null && !sameNameSet((namedBefore ?? []).filter((n) => !isRetiredPermission(n)), base)) throw namesMoved('base_moved');
    // A name the save ADDS must be one the actor's role holds (the delegation rule); a name the office already carried may
    // stay, but only while it still does (the write below is conditional on it).
    const keptNotHeld = 'permissions_granted' in dbUpdates
        ? await assertMayNameOnOffice(organizationId, actor, dbUpdates.permissions_granted as string[], namedBefore, positionIdOrNull(positionId))
        : [];

    // Switching an office to Elected hands its seats to the electorate, so it is a seating decision: the delegation rule
    // of the hand seating holds here too (an office that gives a released permission the actor's ROLE lacks stays as it
    // is unless the actor holds the system Admin role). Judged on the names the office will carry after this save. The
    // write then lands only while the office is still not Elected as read, so the check cannot be raced past.
    const electedFrom = dbUpdates.fill_method === 'Elected' ? await officeBecomingElected(organizationId, positionId) : null;
    if (electedFrom !== null) {
        const namesAfter = 'permissions_granted' in dbUpdates ? dbUpdates.permissions_granted as string[] : electedFrom.named;
        await assertMaySeatWithGrants(actor, { permissions_granted: namesAfter }, organizationId, positionIdOrNull(positionId), 'elect');
    }

    let write = supabase.from('government_positions')
        .update(dbUpdates).eq('id', positionId).eq('organization_id', organizationId);
    if (electedFrom !== null) {
        write = electedFrom.fillMethod === null ? write.is('fill_method', null) : write.eq('fill_method', electedFrom.fillMethod);
    }
    if (keptNotHeld.length > 0) write = write.contains('permissions_granted', keptNotHeld);
    // With a base: exactly the list just read, on a live office (the compare-and-set closes the read-to-write window).
    if (base !== null) {
        write = write.contains('permissions_granted', namedBefore ?? []).containedBy('permissions_granted', namedBefore ?? []).is('archived_at', null);
    }
    const guarded = keptNotHeld.length > 0 || base !== null || electedFrom !== null;
    const { data: matched, error } = await write.select('id');
    // A size below the live seats, a move that doubles a holder's chamber seat, or an office abolished with live
    // seats is refused by the database; said here in words (409).
    throwIfSeatRule(error, organizationId, { positionId: positionIdOrNull(positionId) });
    throwIfNameTaken(error, organizationId, 'an office', updates.name, OFFICE_NAME_RULE);
    handleSupabaseError({ error, message: 'Failed to update government position' });
    if (guarded && (!Array.isArray(matched) || matched.length === 0)) throw namesMoved('names_moved');
    // Unguarded: a missing or another org's office is the one 404, nothing released, told or signalled.
    assertWroteRow(matched, organizationId, { positionId: positionIdOrNull(positionId) });
    // An office that no longer votes on bills releases its holders from the bill votes they owed. Judged on what the
    // database now holds: a holder still on a live voting seat (this one or another) keeps them. Never fails the update.
    if ('can_vote_legislation' in dbUpdates) await releaseBillVotesOfOffice(organizationId, positionId);
    // An office that no longer judges takes its holders off the benches of the cases being heard (never fails the update;
    // gov_enter_judgment refuses a seat in an office that cannot judge whatever the bench row says).
    if (dbUpdates.can_judge === false) await releaseBenchSeatsOfOffice(organizationId, positionId);
    // An office whose named permissions changed changes what its live holders may do; their clients re-read themselves
    // (id-only user_update; never fails the update). Its powers (can_*) are not permissions: the seat checks read them
    // on the server and the Government screens re-read on government_update, so a powers edit tells nobody.
    if ('permissions_granted' in dbUpdates && !sameNameSet(namedBefore, dbUpdates.permissions_granted)) {
        await fanOutOfficeHolders(organizationId, [positionId]);
    }
    broadcastGovernmentUpdate(organizationId, 'structure', positionIdOrNull(positionId));
}

/**
 * An office of this org that a save would switch to Elected: its fill method as read and the names it carries now. Null
 * when it is already Elected (nothing changes hands) or is not this org's (the write then matches nothing: the one
 * 404). A read that fails throws: the switch is never judged on a guess.
 */
async function officeBecomingElected(organizationId: string, positionId: number): Promise<{ fillMethod: string | null; named: string[] } | null> {
    const { data, error } = await supabase.from('government_positions')
        .select('fill_method, permissions_granted')
        .eq('id', positionId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the office.' });
    const row = data as { fill_method?: string | null; permissions_granted?: unknown } | null;
    if (!row || row.fill_method === 'Elected') return null;
    const named = Array.isArray(row.permissions_granted) ? row.permissions_granted.filter((n): n is string => typeof n === 'string') : [];
    return { fillMethod: row.fill_method ?? null, named };
}

/** The names an office of this org carries now, or null when it could not be read. */
async function officeNamesOf(organizationId: string, positionId: number): Promise<string[] | null> {
    const { data, error } = await supabase.from('government_positions')
        .select('permissions_granted')
        .eq('id', positionId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error || !data) return null;
    const named = (data as { permissions_granted?: unknown }).permissions_granted;
    return Array.isArray(named) ? named.filter((n): n is string => typeof n === 'string') : [];
}

/**
 * The names an office carries now, read strictly for a save that sent the list it loaded; a live office of this org, else
 * ONE 404 (missing, another org's or abolished).
 */
async function liveOfficeNamesOf(organizationId: string, positionId: number): Promise<string[]> {
    const { data, error } = await supabase.from('government_positions')
        .select('permissions_granted, archived_at')
        .eq('id', positionId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the office.' });
    const row = data as { permissions_granted?: unknown; archived_at?: string | null } | null;
    if (!row || row.archived_at != null) {
        throw new RenderableDenial(GOV_GONE_WORDS.office, {
            auditEvent: 'authz.office_grant.denied',
            outcome: 'refused',
            clientCode: 'OFFICE_GONE',
            httpStatus: 404,
            fields: { organizationId, positionId: positionIdOrNull(positionId), reason: 'not_found' },
        });
    }
    return Array.isArray(row.permissions_granted) ? row.permissions_granted.filter((n): n is string => typeof n === 'string') : [];
}

/** The list a save says it loaded: names only (retired ones left out), at most what an office can carry; else a 400. */
function baseNamesOf(raw: unknown, organizationId: string, positionId: number): string[] {
    const ok = Array.isArray(raw) && raw.length <= OFFICE_GRANT_MAX * 2 && raw.every((n) => typeof n === 'string' && n !== '' && n.length <= 100);
    if (!ok) {
        throw new RenderableDenial('Those are not valid permissions.', {
            auditEvent: 'authz.office_grant.denied',
            clientCode: 'OFFICE_GRANT_REFUSED',
            httpStatus: 400,
            fields: { organizationId, positionId: positionIdOrNull(positionId), reason: 'bad_base' },
        });
    }
    return (raw as string[]).filter((n) => !isRetiredPermission(n));
}

/** The same names, in any order (null or a non-list is never the same: tell). */
function sameNameSet(before: readonly string[] | null, after: unknown): boolean {
    if (before === null || !Array.isArray(after)) return false;
    const a = new Set(before);
    const b = new Set(after.filter((n): n is string => typeof n === 'string'));
    return a.size === b.size && [...a].every((n) => b.has(n));
}

/**
 * A client-supplied branch id, asserted in this org. Returns the validated id. Another org's, a missing one, or none where
 * one is required is the ONE 404, never a cross-org record for a value that names nothing.
 */
async function assertGovBranchInOrg(branchId: unknown, organizationId: string, fnName: string): Promise<number> {
    const [id] = await assertIdsInOrg('government_branches', [branchId], organizationId, {
        fn: fnName,
        message: 'That branch does not belong to this organization.',
        field: 'branchId',
    });
    if (id === undefined) throw recordGoneDenial(organizationId, { fn: fnName });
    return id;
}

/**
 * Apply a new order to positions within a single branch (or to top-level
 * positions when branchId is null). Validates branch membership when scoped.
 * Mirrors reorderGroupShips (lib/db/fleet.ts).
 */
/**
 * Prove every position sits in the branch whose order is being rewritten.
 *
 * The SELECT predicate must match the UPDATE's exactly, branch-null case included —
 * otherwise a position from the unassigned pool could be reordered into a branch, or
 * vice versa, and the scoped UPDATE would just no-op without saying so.
 */
async function assertPositionsInBranch(organizationId: string, branchId: number | null, ids: number[]): Promise<void> {
    let q = supabase.from('government_positions')
        .select('id')
        .eq('organization_id', organizationId)
        .in('id', ids);
    q = branchId !== null ? q.eq('branch_id', branchId) : q.is('branch_id', null);
    const { data, error } = await q.order('id', { ascending: true }).limit(MAX_REORDER);
    // A read that failed is a failure, never a cross-org record.
    handleSupabaseError({ error, message: 'Could not read the offices.' });
    // An office of another branch, another org or none: the ONE 404, the branch confirmed above or the pool.
    if ((data || []).length !== ids.length) throw recordGoneDenial(organizationId, { fn: 'reorderGovernmentPositions', branchId });
}

export async function reorderGovernmentPositions(branchId: number | null, orderedIds: unknown, organizationId: string, baseIds?: unknown) {
    if (!organizationId) throw new Error('reorderGovernmentPositions: organizationId is required');
    // Anything that is not a positive safe integer means the unassigned pool. The
    // client can send undefined/NaN here, and `!== null` would have treated those as
    // a real branch id and then written branch_id = NaN into the predicate.
    const branch = typeof branchId === 'number' && Number.isSafeInteger(branchId) && branchId > 0 ? branchId : null;

    if (branch !== null) {
        // Defense-in-depth: confirm the branch belongs to the caller's org
        // so a crafted payload can't reorder another tenant's positions.
        const { data: found, error: branchError } = await supabase.from('government_branches')
            .select('id')
            .eq('id', branch)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error: branchError, message: 'Could not read the branch.' });
        // Another org's branch or none: the ONE 404.
        if (!found) throw recordGoneDenial(organizationId, { fn: 'reorderGovernmentPositions', branchId: branch });
    }

    const ids = normalizeOrder(orderedIds, 'reorderGovernmentPositions');
    await assertPositionsInBranch(organizationId, branch, ids);
    // The stale-list guard (the offices in no branch are one sibling set).
    await assertOrderBase(organizationId, 'offices', branch, ids, baseIds);

    const results = await runChunked(ids, REORDER_CONCURRENCY, (id, idx) => {
        const q = supabase.from('government_positions')
            .update({ sort_order: (idx + 1) * 10 })
            .eq('id', id)
            .eq('organization_id', organizationId);
        return branch !== null ? q.eq('branch_id', branch) : q.is('branch_id', null);
    });
    for (const r of results) {
        handleSupabaseError({ error: r.error, message: 'Failed to reorder government positions' });
    }
    broadcastGovernmentUpdate(organizationId, 'structure');
}

// ---------------------------------------------------------------------------
// Position Holders
// ---------------------------------------------------------------------------

// appointPositionHolder moved to internal.ts (breaks the structure ↔ elections
// import cycle; re-exported below for existing call sites via lib/db.ts).
// vacateAllPositions lives there too, so lib/db/users.ts can import it directly.
export { appointPositionHolder, vacateAllPositions } from './internal.js';
export type { VacateReason } from './internal.js';

/**
 * Unseat one holder. The end reason is always 'removed', the token a permanent ban's vacate
 * writes (vacateAllPositions): any hr:view holder reads position history, `end_reason` included,
 * so a manual removal and a ban must leave the same row.
 */
export async function removePositionHolder(holderId: number, reason: Extract<VacateReason, 'removed'>, organizationId: string, actor?: GovActor) {
    // The eviction half of the apex ceiling. Guarding only the appointment side
    // would leave the hole open: unseating a duly elected head of state nullifies
    // a completed election on its own, and it was reachable with nothing but the
    // operational `gov:manage` — a seeded DISPATCHER default. Resolve which
    // position this holder sits in, org-scoped, before deciding.
    //
    // Only a LIVE seat is removed. A seat past its recorded term end already ended then; the
    // terms job records it as 'term_ended' at that instant, and a removal must not overwrite that
    // with 'removed' and a later date — so the read and the write both carry the live test.
    const nowIso = new Date().toISOString();
    const lookup = supabase.from('government_position_holders')
        .select('id, position_id, position:government_positions!inner(id, organization_id, fill_method, can_vote_legislation, can_propose_legislation, can_veto_legislation, can_call_elections, can_issue_orders, can_judge, permissions_granted)')
        .eq('id', holderId)
        .eq('organization_id', organizationId)
        .limit(1);
    const { data: found, error: readError } = await liveSeatFilter(lookup, nowIso);
    // A failed read must not look like "no such holder": that would skip the ceiling below.
    handleSupabaseError({ error: readError, message: 'Could not read the office holder.' });
    const holder = (found ?? [])[0] ?? null;
    // No live holder in this org: fall through to the update, which matches nothing and
    // answers the one 404 (a missing seat and another org's alike), nothing told.
    if (holder) {
        const position = Array.isArray(holder.position) ? holder.position[0] : holder.position;
        // Fail CLOSED when the embed is absent. The !inner join means a live holder
        // always HAS a position, so this changes no working path.
        if (!position) {
            throw new SecurityDenial('Unable to verify this office before unseating its holder.', {
                auditEvent: 'authz.apex_office.denied',
                fields: {
                    organizationId,
                    actorUserId: actor?.id ?? null,
                    positionId: holder.position_id ?? null,
                    reason: 'position_embed_missing',
                },
            });
        }
        await assertCanChangeApexHolder(actor, position, organizationId, holder.position_id, 'removePositionHolder');
    }

    const { data: ended, error } = await liveSeatFilter(supabase.from('government_position_holders')
        .update({ ended_at: nowIso, end_reason: reason })
        .eq('id', holderId)
        .eq('organization_id', organizationId), nowIso)
        .select('user_id, position_id');
    handleSupabaseError({ error, message: 'Failed to remove position holder' });
    assertWroteRow(ended, organizationId, { holderId: auditId(holderId) });
    const endedSeats = (ended ?? []) as Array<{ user_id: number; position_id: number | null }>;
    // A member left with no seat that votes on bills owes no bill vote any more (never fails the removal).
    await releaseBillVotesOf(organizationId, endedSeats.map((s) => s.user_id));
    // A judge removed from the seat leaves the benches it sat them on; each case is redrawn (never fails the removal).
    await releaseBenchSeatsOf(organizationId, endedSeats.map((s) => s.user_id));
    // The seat's office grants end with it; the member's client re-reads itself (never fails the removal).
    await fanOutSeatChanges(organizationId, endedSeats.map((s) => ({ userId: s.user_id, positionId: s.position_id ?? null })));
    broadcastGovernmentUpdate(organizationId, 'structure', holder?.position_id ?? null);
}
