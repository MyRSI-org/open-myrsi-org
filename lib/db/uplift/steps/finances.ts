// The treasury's three first-run notices.
//
//   finances.open_books  to the people who manage permission sets (admin:config:roles), where Finances is on and the
//                        system Member set reads the ledger (finance:view — the seeded default, "open books by default,
//                        not by decision"): how many members could read every treasury entry when v16 arrived, that it
//                        was the default, that v16 changed nothing, and where to choose (Finances › Accounts & rules).
//                        Written only where somebody holds finance:view. finances.alt_name to the treasurers
//                        (finance:manage): how many active accounts named no in-game alt when v16 arrived. Members see
//                        the alt when they record a deposit. Written only where an active account names none.
//                        finances.statements_v16 to the treasurers (finance:manage), where Finances is on: how many
//                        in-game alts had no typed statement when v16 arrived, and that an alt's first statement can't
//                        tell what happened before it (it admits it cannot know the past). Written only where such an
//                        alt exists.
//
// FYI ONLY (`owedSources: []`) and no `apply()`: nothing is carried and nothing is owed. Past tense, counts and a link,
// never a name (never an alt's handle); frozen at first write. The `finances` tag follows the module switch
// (RELEASE_NOTICE_TAGS), so the reader also drops all three while Finances is off.
//
// THE COUNT is what the gate admits (console.ts countPermissionHolders: live members whose ROLE holds finance:view
// through the ladder, the system Client role excepted, minus the actively banned). Every read is exact (../reads.ts): a
// cap or rows changing mid-read fail the step, so an undercount is never frozen.

import { grantsSatisfying } from '../../../permissionHolders.js';
import { moduleOn } from '../../../modules.js';
import { placeSystemRoleSlots } from '../../../clientRolePlacement.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { accountCountsToAlt, altKeyOf } from '../../../treasuryStatements.js';
import { countExactly, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep } from '../types.js';
import { UpliftStepError } from '../types.js';
import { countPermissionHolders } from './console.js';
import type { RoleRow } from './roles.js';

/** The module tag (a `module` reach: dropped while Finances is off). */
export const FINANCES_NOTICE_MODULE = 'finances';

/** Who sees the money: the permission it is about, the people told, the notice. */
export const OPEN_BOOKS_PERMISSION = 'finance:view';
export const OPEN_BOOKS_AUDIENCE = 'admin:config:roles';
export const OPEN_BOOKS_KEY = 'open_books';
/** High on the briefing: it is the one notice about who can read the org's money. */
export const OPEN_BOOKS_PRIORITY = 20;

/** The alt: the people told, the notice. */
export const ALT_NAME_AUDIENCE = 'finance:manage';
export const ALT_NAME_KEY = 'alt_name';
export const ALT_NAME_PRIORITY = 45;

/** The statements: the people told (only they can file one), the notice. */
export const STATEMENTS_AUDIENCE = 'finance:manage';
export const STATEMENTS_KEY = 'statements_v16';
export const STATEMENTS_PRIORITY = 46;

/** Accounts & rules, where the first two are changed. */
export const FINANCES_RULES_LINK = '?view=finances&page=accounts';
/** The Treasury, where an alt's statement is filed. */
export const FINANCES_TREASURY_LINK = '?view=finances&page=treasury';
export const FINANCES_LINK_LABEL = 'Have a look →';

const members = (n: number): string => (n === 1 ? '1 member' : `${n} members`);

export const OPEN_BOOKS_TITLE = 'Every member could read your treasury';
export const openBooksBody = (n: number): string =>
    `When v16 arrived, ${members(n)} could read every treasury entry, including who was paid what. That was the default. `
    + '**Nothing changed with v16.** You can choose who sees the money in Finances › Accounts & rules.';

export const altNameTitle = (n: number): string =>
    (n === 1 ? '1 treasury account had no in-game alt' : `${n} treasury accounts had no in-game alt`);
export const ALT_NAME_BODY = 'Members see the alt when they record a deposit. Add it in Finances › Accounts & rules.';

export const statementsTitle = (n: number): string =>
    (n === 1 ? '1 in-game alt had no statement' : `${n} in-game alts had no statement`);
export const STATEMENTS_BODY = 'Statements came with v16: you type what an alt holds and the ledger is checked against it. '
    + "An alt's first statement can't tell what happened before it. File one on the Treasury.";

export const OPEN_BOOKS_RULE = 'D-541';
export const ALT_NAME_RULE = 'D-547';
export const STATEMENTS_RULE = 'D-550';

const ORG_ROLE_CAP = 500;
const PERMISSION_ROW_CAP = 50;
/** The server's own cap on the accounts a checks read takes (lib/db/financeStatements.ts ACCOUNT_CAP). */
const ACCOUNT_ROW_CAP = 500;
const STATEMENT_ROW_CAP = 5_000;

/**
 * The org's system Member role id, found as lib/db/common.ts getSystemRoles finds it (lib/clientRolePlacement.ts
 * placeSystemRoleSlots: by name first, the seed order only beside a placed Client, never the Client role). `roles` must be
 * the org's roles in id order. Null when the slot cannot be told.
 */
export function systemMemberRoleId(roles: readonly RoleRow[]): number | null {
    return placeSystemRoleSlots(roles).member?.id ?? null;
}

/** Is Finances on for the org right now (lib/modules.ts moduleOn: on only when `enabled === true`)? */
async function financesOn(db: UpliftDb, organizationId: string): Promise<boolean> {
    const { data, error } = await db.from('organizations').select('features').eq('id', organizationId).maybeSingle();
    if (error) throw new UpliftStepError("could not read the org's module switches", { cause: error });
    if (!data) throw new UpliftStepError('the organisation row was not found');
    const raw = (data as { features?: unknown }).features;
    const features = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, { enabled?: boolean } | undefined> : {};
    return moduleOn(features, 'finances');
}

/** Does the org's system Member set hold finance:view (any grant that satisfies it)? Exact reads; throws on a failure. */
export async function memberSetReadsLedger(db: UpliftDb, organizationId: string): Promise<boolean> {
    if (!organizationId) throw new Error('memberSetReadsLedger: organizationId is required');
    const roles = await readExactly<RoleRow>("the org's roles", ORG_ROLE_CAP,
        () => db.from('roles').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('roles').select('id, name, is_system').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    const memberId = systemMemberRoleId(roles);
    if (memberId === null) return false;
    const names = grantsSatisfying(OPEN_BOOKS_PERMISSION);
    const perms = await readExactly<{ id: number }>(`the ${OPEN_BOOKS_PERMISSION} permission`, PERMISSION_ROW_CAP,
        () => db.from('permissions').select('id', { count: 'exact', head: true }).in('name', names),
        (from, to) => db.from('permissions').select('id').in('name', names).order('id', { ascending: true }).range(from, to));
    if (perms.length === 0) return false;
    const held = await countExactly("the Member set's grants of the ledger", () => db.from('role_permissions')
        .select('role_id', { count: 'exact', head: true })
        .eq('role_id', memberId)
        .in('permission_id', perms.map((p) => p.id)));
    return held > 0;
}

/** The open-books notice, when somebody reads the ledger. */
export function openBooksNotice(readers: number): ReleaseNoticeDraft | null {
    if (readers <= 0) return null;
    return {
        module: FINANCES_NOTICE_MODULE,
        key: OPEN_BOOKS_KEY,
        priority: OPEN_BOOKS_PRIORITY,
        audiencePermission: OPEN_BOOKS_AUDIENCE,
        title: OPEN_BOOKS_TITLE,
        body: openBooksBody(readers),
        link: FINANCES_RULES_LINK,
        linkLabel: FINANCES_LINK_LABEL,
    };
}

/** The alt notice, when an active account names none. */
export function altNameNotice(unnamed: number): ReleaseNoticeDraft | null {
    if (unnamed <= 0) return null;
    return {
        module: FINANCES_NOTICE_MODULE,
        key: ALT_NAME_KEY,
        priority: ALT_NAME_PRIORITY,
        audiencePermission: ALT_NAME_AUDIENCE,
        title: altNameTitle(unnamed),
        body: ALT_NAME_BODY,
        link: FINANCES_RULES_LINK,
        linkLabel: FINANCES_LINK_LABEL,
    };
}

type AltAccountRow = { game_handle: string | null; balance_cached: number | null; is_active: boolean | null };

/**
 * How many alts the Treasury lists that no statement of this org names: one per alt ignoring case, the alts of accounts that
 * count towards a statement (an alt whose every account is archived at zero holds nothing to state, as the checks read has it).
 * Exact reads; throws on a failure, so an undercount is never frozen.
 */
export async function altsWithNoStatement(db: UpliftDb, organizationId: string): Promise<number> {
    if (!organizationId) throw new Error('altsWithNoStatement: organizationId is required');
    const accounts = await readExactly<AltAccountRow>('the accounts naming an in-game alt', ACCOUNT_ROW_CAP,
        () => db.from('treasury_accounts').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).not('game_handle', 'is', null),
        (from, to) => db.from('treasury_accounts').select('id, game_handle, balance_cached, is_active')
            .eq('organization_id', organizationId).not('game_handle', 'is', null)
            .order('id', { ascending: true }).range(from, to));
    const alts = new Set<string>();
    for (const a of accounts) {
        if (typeof a.game_handle === 'string' && a.game_handle !== '' && accountCountsToAlt(a)) alts.add(altKeyOf(a.game_handle));
    }
    if (alts.size === 0) return 0;
    const statements = await readExactly<{ game_handle: string }>('the treasury statements', STATEMENT_ROW_CAP,
        () => db.from('treasury_statements').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('treasury_statements').select('id, game_handle').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    for (const s of statements) alts.delete(altKeyOf(s.game_handle));
    return alts.size;
}

/** The statements notice, when an alt has none. */
export function statementsNotice(alts: number): ReleaseNoticeDraft | null {
    if (alts <= 0) return null;
    return {
        module: FINANCES_NOTICE_MODULE,
        key: STATEMENTS_KEY,
        priority: STATEMENTS_PRIORITY,
        audiencePermission: STATEMENTS_AUDIENCE,
        title: statementsTitle(alts),
        body: STATEMENTS_BODY,
        link: FINANCES_TREASURY_LINK,
        linkLabel: FINANCES_LINK_LABEL,
    };
}

const outcome = (notices: ReleaseNoticeDraft[], defaulted: StepOutcome['defaulted'] = []): StepOutcome =>
    ({ notices, carried: 0, defaulted, unmatched: { count: 0, ids: [] } });

async function planOpenBooks(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('finances.open_books plan: organizationId is required');
    if (!await financesOn(ctx.db, ctx.org.id)) return outcome([]);
    if (!await memberSetReadsLedger(ctx.db, ctx.org.id)) return outcome([]);
    const readers = await countPermissionHolders(ctx.db, ctx.org.id, OPEN_BOOKS_PERMISSION, Date.now());
    const notice = openBooksNotice(readers);
    return outcome(notice ? [notice] : [], notice ? [{ what: `open books: ${members(readers)} could read the ledger, the Member set's default`, rule: OPEN_BOOKS_RULE }] : []);
}

async function planAltName(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('finances.alt_name plan: organizationId is required');
    const unnamed = await countExactly("the active treasury accounts with no in-game alt", () => ctx.db.from('treasury_accounts')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', ctx.org.id)
        .eq('is_active', true)
        .is('game_handle', null));
    const notice = altNameNotice(unnamed);
    return outcome(notice ? [notice] : []);
}

async function planStatements(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('finances.statements_v16 plan: organizationId is required');
    if (!await financesOn(ctx.db, ctx.org.id)) return outcome([]);
    const notice = statementsNotice(await altsWithNoStatement(ctx.db, ctx.org.id));
    return outcome(notice ? [notice] : []);
}

export const openBooksStep: UpliftStep = Object.freeze({
    id: 'finances.open_books',
    // The v16.0 notice, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: FINANCES_NOTICE_MODULE,
    rule: OPEN_BOOKS_RULE,
    owedSources: Object.freeze([]),
    plan: planOpenBooks,
});

export const altNameStep: UpliftStep = Object.freeze({
    id: 'finances.alt_name',
    release: '16.0',
    module: FINANCES_NOTICE_MODULE,
    rule: ALT_NAME_RULE,
    owedSources: Object.freeze([]),
    plan: planAltName,
});

export const statementsStep: UpliftStep = Object.freeze({
    id: 'finances.statements_v16',
    release: '16.0',
    module: FINANCES_NOTICE_MODULE,
    rule: STATEMENTS_RULE,
    owedSources: Object.freeze([]),
    plan: planStatements,
});
