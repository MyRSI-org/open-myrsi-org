// =============================================================================
// Summary only's one switch. Who sees the money is the system Member set's finance:view plus this one fact, so a
// preset still "adds or removes one permission and switches one server-side filter" and the roles editor still shows
// the truth: the Member set holds finance:view Open books (the switch means nothing while it does); it does not, the
// switch on Summary only: its members read the totals, the categories and their own
//                                              lines (`finance_my`, lib/db/financePosition.ts) and no other read opens;
//                                              it does not, the switch off Officers only. It lives in the org's settings
//                                              (no migration), read uncached: a move is instant. Built from known keys,
//                                              never the client's blob. Only `finance:set_books_summary`
//                                              (admin:config:roles) writes it. The same blob holds the service fee
//                                              account, written only by `finance:set_service_fee_account`
//                                              (finance:manage); each writer keeps the other's key, and lands only over
//                                              the row as it read it.
// =============================================================================

import { supabase, getSystemRoles } from './common.js';
import { SecurityDenial, refusedDenial } from '../errors.js';
import { rolesHoldingPermission } from './permissionHolders.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { log as baseLog } from '../log.js';
import { nextSettingsRev, onlyAtSettingsRev, settingsBlobOf, settingsRevCheckOf, SETTINGS_REV_SELECT, type SettingsRevCheck } from './settingsRev.js';

const log = baseLog.child({ module: 'db.financeBooks' });

export const FINANCES_CONFIG_KEY = 'financesConfig';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** On only for exactly `true`: a missing row, an old blob or anything else is off. */
export const summaryBooksOf = (value: unknown): boolean => isRecord(value) && value.summaryBooks === true;

/** The switch, read now. A failed read throws: the caller says "could not tell", never "off". */
export async function readSummaryBooks(organizationId: string): Promise<boolean> {
    if (!organizationId) throw new Error('readSummaryBooks: organizationId is required');
    const { data, error } = await supabase.from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', FINANCES_CONFIG_KEY)
        .maybeSingle();
    if (error) throw error;
    return summaryBooksOf(data?.value);
}

/** The service fee account, a positive whole id or null (none chosen); anything else reads as none. */
export const serviceFeeAccountOf = (value: unknown): number | null => {
    const id = isRecord(value) ? value.serviceFeeAccountId : undefined;
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
};

type FinancesConfigKnown = { summaryBooks?: true; serviceFeeAccountId?: number };

/** The row as stored: whether there is one, its known keys, its revision and the check a save over it makes. A failed read throws. */
async function readFinancesConfigRow(organizationId: string): Promise<{ found: boolean; known: FinancesConfigKnown; rev: unknown; check: SettingsRevCheck }> {
    const { data, error } = await supabase.from('settings')
        .select(SETTINGS_REV_SELECT)
        .eq('organization_id', organizationId)
        .eq('key', FINANCES_CONFIG_KEY)
        .maybeSingle();
    if (error) throw error;
    const fee = serviceFeeAccountOf(data?.value);
    return {
        found: data !== null && data !== undefined,
        known: { ...(summaryBooksOf(data?.value) ? { summaryBooks: true as const } : {}), ...(fee !== null ? { serviceFeeAccountId: fee } : {}) },
        rev: settingsBlobOf(data?.value).rev,
        check: settingsRevCheckOf(data),
    };
}

/** The blob as stored, rebuilt from its known keys only. A failed read throws. */
async function readFinancesConfig(organizationId: string): Promise<FinancesConfigKnown> {
    return (await readFinancesConfigRow(organizationId)).known;
}

/** The words a save is refused with when another save landed between its read and its write twice (409, nothing saved). */
export const FINANCES_CONFIG_CHANGED_WORDS = 'The finance settings changed while you saved. Nothing was saved. Try again.';

/**
 * A save builds the whole blob from the row it read (`change` sets its own key) and writes only over that row (its `rev`;
 * no row read: inserts only while none exists). A save that lost the row to the other writer runs once more on what that
 * one wrote, so both changes stand; a second loss is a 409 in words. A failed read or write throws, nothing saved.
 */
async function writeFinancesConfig(organizationId: string, change: (known: FinancesConfigKnown) => Record<string, unknown>): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const read = await readFinancesConfigRow(organizationId);
        const value = { ...change(read.known), rev: nextSettingsRev(read.rev) };
        const write = !read.found
            ? supabase.from('settings')
                .upsert({ organization_id: organizationId, key: FINANCES_CONFIG_KEY, value }, { onConflict: 'organization_id,key', ignoreDuplicates: true })
                .select('key')
            : onlyAtSettingsRev(supabase.from('settings').update({ value })
                .eq('organization_id', organizationId)
                .eq('key', 'financesConfig'), read.check)
                .select('key');
        const { data, error } = await write;
        if (error) throw error;
        if (Array.isArray(data) && data.length > 0) return;
    }
    throw refusedDenial(FINANCES_CONFIG_CHANGED_WORDS, {
        auditEvent: 'finance.config.changed', httpStatus: 409, clientCode: 'SETTINGS_CHANGED', fields: { organizationId },
    });
}

export async function writeSummaryBooks(organizationId: string, on: boolean): Promise<void> {
    if (!organizationId) throw new Error('writeSummaryBooks: organizationId is required');
    await writeFinancesConfig(organizationId, ({ summaryBooks: _was, ...rest }) => ({ ...rest, summaryBooks: on }));
}

/** The service fee account chosen in Accounts & rules, read now. A failed read throws. */
export async function readServiceFeeAccount(organizationId: string): Promise<number | null> {
    if (!organizationId) throw new Error('readServiceFeeAccount: organizationId is required');
    return (await readFinancesConfig(organizationId)).serviceFeeAccountId ?? null;
}

export const SERVICE_FEE_ACCOUNT_WORDS = Object.freeze({
    shape: 'Choose an account, or none. Nothing was saved.',
    archived: 'That account is archived. Choose an active account.',
});

/**
 * Choose (or clear, null) the account a completed client job's fee lands on. The account must be this org's (another
 * org's or none: a SecurityDenial, the one audit) and active (words). Completion checks it again.
 */
export async function writeServiceFeeAccount(organizationId: string, accountId: number | null): Promise<void> {
    if (!organizationId) throw new Error('writeServiceFeeAccount: organizationId is required');
    if (accountId !== null) {
        const { data, error } = await supabase.from('treasury_accounts')
            .select('id, is_active')
            .eq('id', accountId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (error) throw error;
        if (!data) {
            throw new SecurityDenial('Treasury account does not belong to this organization.', {
                auditEvent: 'authz.cross_org.denied', fields: { organizationId, accountId },
            });
        }
        if ((data as { is_active?: boolean | null }).is_active === false) {
            throw refusedDenial(SERVICE_FEE_ACCOUNT_WORDS.archived, {
                auditEvent: 'finance.service_fee_account.refused', httpStatus: 409, clientCode: 'ACCOUNT_ARCHIVED', fields: { organizationId, accountId },
            });
        }
    }
    await writeFinancesConfig(organizationId, ({ serviceFeeAccountId: _was, ...rest }) => (accountId === null ? rest : { ...rest, serviceFeeAccountId: accountId }));
}

/** The system Member set, and whether it reads the ledger (holds finance:view through the ladder). A failed read throws. */
export async function readMemberSetReads(organizationId: string): Promise<{ memberRoleId: number; reads: boolean; holding: number[] }> {
    if (!organizationId) throw new Error('readMemberSetReads: organizationId is required');
    const sys = await getSystemRoles(organizationId);
    if (!sys.member) throw new Error('the Member set could not be placed');
    const holders = await rolesHoldingPermission(organizationId, 'finance:view');
    if (holders.saturated) throw new Error('the sets that read the ledger could not all be read');
    return { memberRoleId: sys.member.id, reads: holders.roleIds.includes(sys.member.id), holding: holders.roleIds };
}

/**
 * The ONE rule for who the preset never narrows: a finance:view holder, through any set or office. othersMoneyWithheldFrom
 * and the treasury's money reads (lib/db/financePosition.ts readBooksFor, getMyMoney's early start) all go by it.
 */
export const readsLedgerWhole = (viewer: { permissions?: readonly string[] | null }): boolean =>
    permissionSatisfied(viewer.permissions ?? [], 'finance:view');

/**
 * Whether the preset withholds other members' amounts from this reader: never for a finance:view holder, through any set or
 * office; else while the Member set holds no finance:view, on any set and whatever the switch says (Summary only and
 * Officers only alike, so the stricter preset never reads wider). Open books never. A read that failed narrows (fail
 * closed). Read now, uncached: a preset move is instant.
 */
export async function othersMoneyWithheldFrom(organizationId: string, viewer: { permissions?: readonly string[] | null }): Promise<boolean> {
    if (!organizationId) throw new Error('othersMoneyWithheldFrom: organizationId is required');
    if (readsLedgerWhole(viewer)) return false;
    try {
        return !(await readMemberSetReads(organizationId)).reads;
    } catch (err) {
        log.warn('the books preset could not be told: other members pay withheld', { organizationId, err });
        return true;
    }
}
