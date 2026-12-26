// =============================================================================
// Announce a certificate
// =============================================================================
// The member's own choice, per certificate, from its line on their training record: one post in the org's About me
// channel (no Academy Discord key exists) through postAnnouncementToRoom, naming only the member, the certificate and
// the signer ("<name> holds <certificate>, issued by <signer>"; no grade, note, reason or date; no link, as the plan
// names no record address for a certificate).
//
// Always the dispatcher-forced userId's own holding: the payload names a certificate, never a member. A Client is refused
// by the system Client ROLE ID (the dispatcher's namespace denial first; here again, failing closed when the role cannot
// be placed). The certificate is this org's (the opaque cross-org denial otherwise) and held by the caller now (a
// withdrawn one is no row: refused in words). user_certifications.announced_at (033) is claimed first by a
// compare-and-set on NULL, so two requests at once post once; it stays for a post Discord answered with a 2xx, and for
// one whose answer was lost after the request may have reached Discord (`unconfirmed`: never posted twice); it is
// released when nothing was posted. Each outcome but `posted` is refused in words the screen shows.

import { supabase, handleSupabaseError, getSystemRoles } from '../common.js';
import { SecurityDenial } from '../../errors.js';
import { log as baseLog } from '../../log.js';
import { memberLabel } from '../structureMeets.js';
import { postAnnouncementToRoom, type AnnouncementOutcome } from '../notificationRooms.js';
import { academyRefusal, wireId } from './guards.js';
import type { AcademyRefusal } from '../../academy.js';

const log = baseLog.child({ module: 'db.academy.announce' });

/** A holding's columns the announcement reads. */
const ANNOUNCE_HOLDING_COLS = 'certification_id, awarded_by, announced_at';

/** What each outcome that posted nothing answers, in words. */
const NOT_POSTED: Record<Exclude<AnnouncementOutcome, 'posted' | 'unconfirmed'>, AcademyRefusal> = {
    no_channel: 'ANNOUNCE_NO_CHANNEL',
    no_bot: 'ANNOUNCE_NO_BOT',
    failed: 'ANNOUNCE_FAILED',
};

/** The one line a post carries: the member, the certificate and the signer, nothing else (no signer read: none named). */
export function announcementLine(member: string, certificate: string, signer: string | null): string {
    return signer ? `${member} holds ${certificate}, issued by ${signer}` : `${member} holds ${certificate}`;
}

interface PersonRow { id: number; name: string | null; display_name: string | null; role_id?: number | null }

const crossOrg = (organizationId: string, fields: Record<string, number | null>) =>
    new SecurityDenial('Certification does not belong to this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, ...fields } });

/** academy:announce_certificate (academy:view): the caller's own certificate announced once in the About me channel. */
export async function announceCertificate(organizationId: string, userId: number, rawCertificationId: unknown): Promise<{ certificationId: number; announcedAt: string }> {
    if (!organizationId) throw new Error('announceCertificate: organizationId is required');
    const certificationId = wireId(organizationId, 'certificationId', rawCertificationId, 'Certification does not belong to this organisation.');

    // The caller, in this org, by the system Client ROLE ID (never by what the role holds).
    const { data: me, error: meError } = await supabase.from('users').select('id, name, display_name, role_id')
        .eq('organization_id', organizationId).eq('id', userId).maybeSingle();
    handleSupabaseError({ error: meError, message: 'Failed to read your record' });
    if (!me) throw crossOrg(organizationId, { userId });
    const roles = await getSystemRoles(organizationId).catch(() => null);
    const clientRoleId = roles?.client?.id;
    if (typeof clientRoleId !== 'number' || !Number.isSafeInteger(clientRoleId)) throw academyRefusal(organizationId, 'ANNOUNCE_UNCHECKED', { userId, certificationId });
    if ((me as PersonRow).role_id === clientRoleId) {
        throw new SecurityDenial('This area is not available to clients.', { auditEvent: 'authz.client_namespace.denied', fields: { organizationId, userId, certificationId } });
    }

    // The certificate, this org's (user_certifications carries no organization_id: the org's certificates say so).
    const { data: cert, error: certError } = await supabase.from('certifications').select('id, name')
        .eq('organization_id', organizationId).eq('id', certificationId).maybeSingle();
    handleSupabaseError({ error: certError, message: 'Failed to read the certificate' });
    if (!cert) throw crossOrg(organizationId, { certificationId });

    // The caller's holding of it, now. None: never held, another member's, or withdrawn (a withdraw deletes the row).
    const { data: holding, error: holdingError } = await supabase.from('user_certifications').select(ANNOUNCE_HOLDING_COLS)
        .eq('user_id', userId).eq('certification_id', certificationId).maybeSingle();
    handleSupabaseError({ error: holdingError, message: 'Failed to read your certificate' });
    if (!holding) throw academyRefusal(organizationId, 'CERT_NOT_HELD', { userId, certificationId });
    const held = holding as { awarded_by: number | null; announced_at: string | null };
    if (held.announced_at !== null) throw academyRefusal(organizationId, 'CERT_ANNOUNCED', { userId, certificationId });

    // The signer as the roster shows them, in this org; a signer not read here is not named.
    let signer: string | null = null;
    if (typeof held.awarded_by === 'number') {
        const { data: by, error: byError } = await supabase.from('users').select('id, name, display_name')
            .eq('organization_id', organizationId).eq('id', held.awarded_by).maybeSingle();
        handleSupabaseError({ error: byError, message: 'Failed to read who issued the certificate' });
        if (by) signer = memberLabel(by as PersonRow);
    }
    const line = announcementLine(memberLabel(me as PersonRow), String((cert as { name: unknown }).name ?? ''), signer);

    // Claim first: a compare-and-set on NULL, so a second request at once finds it taken and posts nothing.
    const claimedAt = new Date().toISOString();
    const { data: claimed, error: claimError } = await supabase.from('user_certifications').update({ announced_at: claimedAt })
        .eq('user_id', userId).eq('certification_id', certificationId).is('announced_at', null)
        .select('certification_id');
    handleSupabaseError({ error: claimError, message: 'Failed to announce your certificate' });
    if (!claimed || (claimed as unknown[]).length === 0) throw academyRefusal(organizationId, 'CERT_ANNOUNCED', { userId, certificationId });

    let outcome: AnnouncementOutcome;
    try {
        outcome = await postAnnouncementToRoom(organizationId, 'about_me', { line, link: null });
    } catch (err) {
        log.warn('an announcement threw', { organizationId, userId, certificationId, err });
        outcome = 'failed';
    }
    if (outcome === 'posted') return { certificationId, announcedAt: claimedAt };
    // The request may have reached Discord and its answer was lost: the claim stays, so it is never posted twice, and
    // the member is told it may be in the channel (never "failed, try again").
    if (outcome === 'unconfirmed') throw academyRefusal(organizationId, 'ANNOUNCE_UNCONFIRMED', { userId, certificationId });

    // Posted nothing: give the claim back (only this request's own), so the certificate reads unannounced.
    const { error: releaseError } = await supabase.from('user_certifications').update({ announced_at: null })
        .eq('user_id', userId).eq('certification_id', certificationId).eq('announced_at', claimedAt);
    if (releaseError) log.error('an announcement not posted kept its claim', { organizationId, userId, certificationId, code: releaseError.code });
    throw academyRefusal(organizationId, NOT_POSTED[outcome], { userId, certificationId });
}
