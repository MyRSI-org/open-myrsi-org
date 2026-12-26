// The first Admin of an install, as in 15.x: a one-time code in the server's own console. Whoever can read that console runs the
// server. The first Discord sign-in that gives the code becomes Admin; the code is gone in the same statement (api/actions/auth.ts).
import { randomBytes } from 'node:crypto';
import { supabase } from './supabaseServer.js';
import { THE_ORG_ID } from './installation.js';
import { adminRoleAsRead, seedNeverSeeded } from './orgSetup.js';
import { refusedDenial } from './errors.js';
import { log as baseLog } from './log.js';

const log = baseLog.child({ module: 'lib.firstBoot' });

export const SETUP_CODE_KEY = 'admin_setup_code';
/** As long as a code is taken for (api/actions/auth.ts, CODE_TTL). An older one is made again. */
const CODE_HOURS = 72;
const CODE_RE = /^SETUP-[0-9A-F]{16}$/;

export const newSetupCode = (): string => `SETUP-${randomBytes(8).toString('hex').toUpperCase()}`;

/** Plain lines, not the JSON log: to be read and copied in any host's console, whatever LOG_LEVEL is. The log never holds the code. */
export function printSetupCode(code: string, what: string): void {
    const line = '='.repeat(66);
    const lines = ['', line, '  MYRSI SETUP', line, '', `  ${what}`, '', `      >>>   ${code}   <<<`, '',
        '  It works once. If it is lost, restart the server to see it again.', line, ''];
    console.log(lines.join('\n'));
    log.warn('a setup code was printed to the console');
}
export const CLAIM_CODE_SAYS = 'YOUR ONE-TIME ADMIN CODE. Enter it on your MyRSI site:';

/** Whether the organisation has a live member on its Admin role. Throws where that could not be read: never taken for "none". */
export async function adminExists(organizationId: string = THE_ORG_ID): Promise<boolean> {
    if (!organizationId) throw new Error('adminExists: organizationId is required');
    const role = await adminRoleAsRead(organizationId);
    if (role.state !== 'placed' && role.state !== 'bare') return false;
    const { count, error } = await supabase.from('users').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('role_id', role.id).is('deleted_at', null);
    if (error || typeof count !== 'number') throw Object.assign(new Error('whether there is an admin could not be read'), { code: error?.code });
    return count > 0;
}

export const ADMIN_IS_HERE_WORDS = 'This organisation already has an admin, so the setup code does nothing any more. Ask them to give you a role.';

/** The setup code makes the first admin and no other. */
export async function assertNoAdminYet(organizationId: string): Promise<void> {
    let there: boolean;
    try {
        there = await adminExists(organizationId);
    } catch (e) {
        log.error('a claim could not check for an admin', { organizationId, code: (e as { code?: unknown })?.code ?? null });
        throw new Error('The claim could not be checked, so your code has not been used. Try again in a moment.', { cause: e });
    }
    if (!there) return;
    // A code nobody needs any more is not left lying about.
    const { error } = await supabase.from('settings').delete().eq('organization_id', organizationId).eq('key', SETUP_CODE_KEY);
    if (error) log.warn('an unneeded setup code was not removed', { organizationId, code: error.code });
    throw refusedDenial(ADMIN_IS_HERE_WORDS, { auditEvent: 'auth.claim.admin_exists', fields: { organizationId }, httpStatus: 409 });
}

/**
 * For an organisation with no admin: its first roles and records, then a code to claim it with. One that is still good is printed
 * again and never replaced. `wizardCode`: the code the browser setup was opened with, so that the same one makes the admin.
 */
export async function runFirstBoot(wizardCode: string | null): Promise<'admin' | 'code'> {
    if (await adminExists()) return 'admin';
    const seeded = await seedNeverSeeded(THE_ORG_ID);
    if (seeded === 'failed' || seeded === 'busy') throw new Error('the starting roles and records were not written');
    if (await adminExists()) return 'admin';

    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', THE_ORG_ID).eq('key', SETUP_CODE_KEY).maybeSingle();
    if (error) throw Object.assign(new Error('the setup code could not be read'), { code: error.code });
    const kept = data?.value as { code?: unknown; created_at?: unknown } | null | undefined;
    const age = Date.now() - Date.parse(String(kept?.created_at ?? ''));
    if (typeof kept?.code === 'string' && CODE_RE.test(kept.code) && age < CODE_HOURS * 3_600_000 && (wizardCode === null || kept.code === wizardCode)) {
        printSetupCode(kept.code, CLAIM_CODE_SAYS);
        return 'code';
    }
    const code = wizardCode ?? newSetupCode();
    const { error: unwritten } = await supabase.from('settings').upsert(
        { organization_id: THE_ORG_ID, key: SETUP_CODE_KEY, value: { code, created_at: new Date().toISOString(), failed_attempts: 0 } },
        { onConflict: 'organization_id,key' });
    if (unwritten) throw Object.assign(new Error('the setup code was not written'), { code: unwritten.code });
    printSetupCode(code, CLAIM_CODE_SAYS);
    return 'code';
}
