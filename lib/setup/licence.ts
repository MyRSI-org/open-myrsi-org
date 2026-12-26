// The agreement to the licence: who agreed, when, and to which text. Kept in the settings under `licence_accepted`, once.
import { supabase } from '../supabaseServer.js';
import { THE_ORG_ID } from '../installation.js';
import { refusedDenial } from '../errors.js';
import { licenceText } from './files.js';

export const LICENCE_KEY = 'licence_accepted';

/** Without this row an install has no admin and the site does not open. */
export const LICENCE_FIRST_WORDS = 'The licence has to be agreed to first. Open this site again and follow the setup.';

export interface Agreement {
    at: string;
    /** The SHA-256 of LICENCE.md as it was shown. */
    textSha256: string;
    /** `discord`: an admin of the organisation, signed in. `console`: somebody with the code from the server's own console. */
    by: 'discord' | 'console';
    userId: number | null;
    name: string | null;
}

/** What is written for an agreement given now. */
export const agreementNow = (who: Pick<Agreement, 'by' | 'userId' | 'name'>, now = new Date()): Agreement =>
    ({ at: now.toISOString(), textSha256: licenceText().sha256, ...who });

/** The first agreement stands: a second one, or a second server, changes nothing. */
export async function recordAgreement(a: Agreement): Promise<void> {
    const { error } = await supabase.from('settings').upsert(
        { organization_id: THE_ORG_ID, key: LICENCE_KEY, value: { ...a } }, { onConflict: 'organization_id,key', ignoreDuplicates: true });
    if (error) throw Object.assign(new Error('the agreement was not written'), { code: error.code });
}

async function read(organizationId: string): Promise<Partial<Agreement> | null> {
    if (!organizationId) throw new Error('licence: organizationId is required');
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', organizationId).eq('key', LICENCE_KEY).maybeSingle();
    if (error) throw new Error('Whether the licence was agreed to could not be checked. Try again in a moment.');
    const v: unknown = data?.value;
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Partial<Agreement> : null;
}

export const isAgreement = (v: unknown): boolean =>
    v !== null && typeof v === 'object' && typeof (v as Partial<Agreement>).at === 'string' && typeof (v as Partial<Agreement>).textSha256 === 'string';

/** Refuses to make anybody the first admin of an install whose licence nobody agreed to. */
export async function assertLicenceAgreed(organizationId: string): Promise<void> {
    if (!isAgreement(await read(organizationId))) throw refusedDenial(LICENCE_FIRST_WORDS, { auditEvent: 'auth.claim.licence_missing', fields: { organizationId }, httpStatus: 409 });
}

/** Whoever agreed on a new install had no account yet. The account their code made is theirs. */
export async function nameWhoAgreed(organizationId: string, userId: number, name: string): Promise<void> {
    const have = await read(organizationId);
    if (!have || !isAgreement(have) || (have.userId ?? null) !== null) return;
    const { error } = await supabase.from('settings').update({ value: { ...have, userId, name } }).eq('organization_id', organizationId).eq('key', LICENCE_KEY);
    if (error) throw Object.assign(new Error('who agreed to the licence was not written'), { code: error.code });
}
