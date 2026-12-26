
import { supabase, handleSupabaseError, broadcastToOrg, moduleSwitchOf } from './common.js';
import { SecurityDenial } from '../errors.js';
import { logDiplomaticEvent } from './diplomacy.js';
import { randomBytes, createHash } from 'node:crypto';
import { encryptSecret } from '../crypto.js';
import { revokeApiKey } from './system.js';
import { log as baseLog } from '../log.js';
import { requireUuid } from '../pgrest.js';
import { publicAppUrlOr } from '../ssrfGuard.js';
import { publicAddress, THE_ORG_ID } from '../installation.js';
import { allianceGone, assertPartnerInSight, declineAllianceRequest, newRequestStamps, otherPartyOf, allianceRefusal, stillOpenAt } from './alliances/requests.js';
import { askToBecomeAllies, assertBothSwitchedOn, clearingAsk, readAllyAsk, settleAskOwed, NO_ASK } from './alliances/allyAsk.js';
import { oweRequest, resolveRequestOwed, tellRequestAnswered, tellStandingChanged, byActor } from './alliances/notices.js';
import { endAllianceTerms, startJointOps } from './alliances/terms.js';
import { NEW_AGREEMENT, type AllianceStanding } from '../alliances.js';
import { orgIsOffline, orgsWithheldFrom } from './alliances/reads/partners.js';
import type { IntelReaderSource } from '../intelReader.js';

const log = baseLog.child({ module: 'db.alliances' });

// Our face's save (alliance:update_profile): the one profile's bounded fields, the ladder and its consequences live in
// lib/db/alliances/profile.ts. The name stays for the barrel's callers.
export { saveOurFace as upsertOrgDirectoryProfile } from './alliances/profile.js';

// --- Alliance Lifecycle ---

// The v15 relationships list and its by-id fetcher (the `alliances` and `alliance_detail` subsets,
// alliance:get_alliances) are retired with the v15 directory (alliance:get_directory): Relations reads the board.

const STANDINGS: readonly AllianceStanding[] = ['Alliance', 'Neutral', 'Rivalry'];

export async function sendAllianceRequest(
    fromOrgId: string, toOrgId: string, type: string, message: string | null, actorUserId?: number | null, viewer?: IntelReaderSource | null,
) {
    if (!fromOrgId) throw new Error('sendAllianceRequest: organizationId is required');
    const toId = requireUuid(toOrgId, 'toOrgId');
    if (fromOrgId === toId) throw new Error('Cannot form alliance with yourself');
    const standing = (type || 'Alliance') as AllianceStanding;
    if (!STANDINGS.includes(standing)) throw new Error(`Invalid alliance type: ${type}`);

    // Both orgs listed in the directory, said in one set of words whichever side is not. The sender must be presentable
    // (the recipient would see "Unknown Org"), and the recipient must have opted IN: without it a request (and its
    // free-text `message`, logged to the recipient's timeline) could be fired at ANY org UUID, and the one-sided
    // Pending row would surface an org that left the directory.
    const { data: senderProfile, error: profileErr } = await supabase.from('org_directory_profiles')
        .select('display_name, is_listed')
        .eq('organization_id', fromOrgId)
        .maybeSingle();
    if (profileErr) handleSupabaseError({ error: profileErr, message: 'Failed to verify organization profile' });
    const { data: targetProfile, error: targetErr } = await supabase.from('org_directory_profiles')
        .select('is_listed')
        .eq('organization_id', toId)
        .maybeSingle();
    if (targetErr) handleSupabaseError({ error: targetErr, message: 'Failed to verify target organization' });
    if (!senderProfile?.display_name || senderProfile.is_listed !== true || targetProfile?.is_listed !== true) {
        throw allianceRefusal(fromOrgId, 'BOTH_LISTED', { partnerOrgId: toId });
    }

    // An org withheld from the sender (its Intelligence subject holds something above them) is the ONE 404, partner or not, before the live pair is looked at, so
    // LIVE_PAIR never tells a withheld partner from a stranger. The directory draws a withheld org as a stranger, its button too, so this answer is what stops it. The
    // sender is the session's member; none is the narrowest reader.
    if ((await orgsWithheldFrom(fromOrgId, viewer, [toId])).has(toId.toLowerCase())) {
        throw allianceRefusal(fromOrgId, 'RECORD_GONE', { partnerOrgId: toId });
    }
    // An org the platform has taken offline (suspended or closed) is refused in words; the directory lists it as
    // offline with no Request.
    if (await orgIsOffline(toId)) throw allianceRefusal(fromOrgId, 'ORG_OFFLINE', { partnerOrgId: toId });

    // Ensure canonical ordering (smaller UUID first) to prevent duplicate reversed entries
    const [orgA, orgB] = fromOrgId < toId ? [fromOrgId, toId] : [toId, fromOrgId];

    // One live row per pair (035's org_alliances_one_live_pair): a waiting request or a live relationship either way is
    // refused in words before the insert, and the index's 23505 (a request racing this one) the same.
    const { data: live, error: liveErr } = await supabase.from('org_alliances')
        .select('id')
        .eq('org_a_id', orgA).eq('org_b_id', orgB)
        .in('status', ['Pending', 'Active'])
        .limit(1);
    handleSupabaseError({ error: liveErr, message: 'Failed to check for an existing relationship' });
    if ((live ?? []).length > 0) throw allianceRefusal(fromOrgId, 'LIVE_PAIR', { partnerOrgId: toId });

    // .select('id') so the realtime emit below can carry the new row's id
    // (Phase 4 id-ful targeted hydration).
    const { data: inserted, error } = await supabase.from('org_alliances').insert({
        org_a_id: orgA,
        org_b_id: orgB,
        type: standing,
        status: 'Pending',
        initiated_by: fromOrgId,
        message: message || null,
        // It expires REQUEST_DAYS from now (the clock), and the member who sent it hears how it ends.
        ...newRequestStamps(actorUserId),
    }).select('id').single();
    if (error?.code === '23505') throw allianceRefusal(fromOrgId, 'LIVE_PAIR', { partnerOrgId: toId });
    handleSupabaseError({ error, message: 'Failed to send alliance request' });

    // Timeline — log the request from BOTH sides. Only the requester's event carries
    // the actor id; the recipient sees the event with actor unknown.
    const payload = { type: type || 'Alliance', initiatedBy: fromOrgId };
    await logDiplomaticEvent(fromOrgId, toOrgId, 'alliance_requested', actorUserId ?? null, payload);
    await logDiplomaticEvent(toOrgId, fromOrgId, 'alliance_requested', null, payload);

    // Owed by the TARGET org's signers, in the target's tenant (resolved by every way it ends: requests.ts).
    if (inserted?.id) await oweRequest(toOrgId, { allianceId: inserted.id, fromOrgId });

    // id-only payload — each org's client fetches the row through its own
    // party-scoped by-id endpoint (never row data on the org channel).
    await broadcastToOrg(fromOrgId, 'alliance_update', { allianceId: inserted?.id, kind: 'request' });
    await broadcastToOrg(toOrgId, 'alliance_update', { allianceId: inserted?.id, kind: 'request' });
}

/** A signature that would mint keys whose switches could not both be read. */
export const SHARING_SWITCH_UNREAD_WORDS = 'Nothing was signed: Alliances could not be checked for both orgs. Try again in a few minutes.';

const STANDING_PAIR_COLS = 'id, org_a_id, org_b_id, type, status, org_a_api_key_id, org_b_api_key_id, org_a_feed_id, org_b_feed_id';

/** The pair a change of standing acts on, its credential references included, or the ONE 404 (a withheld partner's too). */
async function standingPairOf(allianceId: string, orgId: string, viewer: IntelReaderSource | null | undefined) {
    const { data: alliance, error: fetchErr } = await supabase.from('org_alliances')
        .select(STANDING_PAIR_COLS)
        .eq('id', allianceId)
        .maybeSingle();
    // 22P02: not a uuid, so no such row. Any other failure is a fault.
    if (fetchErr && fetchErr.code !== '22P02') handleSupabaseError({ error: fetchErr, message: 'Failed to fetch alliance' });
    // The alliance row is read by id with NO org filter (it is bilateral and neither side "owns" it), so being a party
    // is the boundary that replaces the org scope; another pair's alliance is answered as a missing one (allianceGone).
    if (!alliance || (alliance.org_a_id !== orgId && alliance.org_b_id !== orgId)) throw allianceGone(orgId, allianceId, !!alliance);
    await assertPartnerInSight(alliance, orgId, viewer);
    return alliance;
}

/**
 * One org changes the standing. Between Neutral and Rivalry, and out of an Alliance, it takes effect at once: leaving takes
 * one org. Into an Alliance it is only an ask (allyAsk.ts): an Alliance takes both, so the pair changes when the other org
 * agrees (agreeToBecomeAllies) and never here.
 */
export async function updateAllianceType(allianceId: string, orgId: string, newType: string, actorUserId?: number | null, viewer?: IntelReaderSource | null) {
    if (!['Alliance', 'Neutral', 'Rivalry'].includes(newType)) {
        throw new Error(`Invalid alliance type: ${newType}`);
    }

    const alliance = await standingPairOf(allianceId, orgId, viewer);
    if (alliance.status !== 'Active') throw new Error('Only active alliances can be reclassified');
    if (alliance.type === newType) return; // no-op
    if (standingFederatesIntel(newType)) return askToBecomeAllies(alliance, orgId, actorUserId);

    // Credentials follow the STANDING: only an Alliance federates intel. They are withdrawn BEFORE the type is written, so a
    // failure leaves the Alliance as it was with its references to retry by, never a rival holding a live key.
    await withdrawAllianceCredentials(alliance, orgId, actorUserId);

    // Claim-first on Active and on the type read, so a dissolve or a second change racing this one leaves it matching
    // nothing. A waiting ask to become allies was asked of the standing that just changed: it goes in the same UPDATE.
    const fromType = alliance.type;
    const { data: claimed, error } = await clearingAsk((cleared) => supabase.from('org_alliances').update({
        ...cleared,
        type: newType as AllianceStanding,
        updated_at: new Date().toISOString()
    }).eq('id', allianceId).eq('status', 'Active').eq('type', fromType).select('id'));
    handleSupabaseError({ error, message: 'Failed to update alliance type' });
    if (((claimed ?? []) as unknown[]).length === 0) throw allianceRefusal(orgId, 'RECORD_GONE', { allianceId });
    // Out of Alliance ends sharing and every term, as an end does (the keys went first, above); propose_term is
    // NOT_ALLIES from here on.
    if (fromType === 'Alliance') await endSharingAndTerms(alliance.id, alliance.org_a_id, alliance.org_b_id, orgId, actorUserId);
    await settleAskOwed(alliance, orgId, actorUserId);
    await logTypeChanged(alliance, fromType, newType, orgId, actorUserId);
    // The other org's signers are told (fixed words, in their tenant); ours acted.
    await tellStandingChanged(otherPartyOf(alliance, orgId), { allianceId });

    await broadcastToOrg(alliance.org_a_id, 'alliance_update', { allianceId, kind: 'relation' });
    await broadcastToOrg(alliance.org_b_id, 'alliance_update', { allianceId, kind: 'relation' });
}

/** A changed standing on both timelines, the actor named in their own org's only. */
async function logTypeChanged(pair: { org_a_id: string; org_b_id: string }, fromType: string, toType: string, orgId: string, actorUserId?: number | null): Promise<void> {
    const payload = { fromType, toType, changedBy: orgId };
    await logDiplomaticEvent(pair.org_a_id, pair.org_b_id, 'alliance_type_changed', pair.org_a_id === orgId ? (actorUserId ?? null) : null, payload);
    await logDiplomaticEvent(pair.org_b_id, pair.org_a_id, 'alliance_type_changed', pair.org_b_id === orgId ? (actorUserId ?? null) : null, payload);
}

/**
 * The asked org's signer agrees to become allies: the one writer that turns a live pair into an Alliance. It provisions as an
 * accept does, and its claim names the partner as the asking org, so an ask withdrawn, answered or replaced between the read
 * and the claim is never agreed to (what was minted is unwound), and an org's own ask never is.
 */
export async function agreeToBecomeAllies(allianceId: string, orgId: string, actorUserId?: number | null, viewer?: IntelReaderSource | null) {
    const alliance = await standingPairOf(allianceId, orgId, viewer);
    const partnerId = otherPartyOf(alliance, orgId);
    const ask = alliance.status === 'Active' && !standingFederatesIntel(alliance.type) ? await readAllyAsk(orgId, alliance.id) : null;
    if (!ask) throw allianceRefusal(orgId, 'RECORD_GONE', { allianceId });
    if (ask.by !== partnerId) throw allianceRefusal(orgId, 'ALLY_ASK_OWN', { allianceId });
    // Both orgs' Alliances switches are read before anything is written (no key, feed, agreement or joint-ops grant), and a
    // switch that could not be read changes nothing.
    await assertBothSwitchedOn(orgId, partnerId, allianceId);
    if (await orgIsOffline(partnerId)) throw allianceRefusal(orgId, 'ORG_OFFLINE', { allianceId });

    // The provisioned ids are written in the SAME update as the type, so a failure never leaves an Alliance whose live keys and
    // feeds no withdrawal can find. Guarded on ALL four references being absent, so a half-provisioned legacy row is not
    // double-minted into a second pair that orphans the first.
    const alreadyProvisioned = !!(alliance.org_a_api_key_id || alliance.org_b_api_key_id
        || alliance.org_a_feed_id || alliance.org_b_feed_id);
    const credentials = alreadyProvisioned ? null : await provisionAllianceCredentials(alliance.org_a_id, alliance.org_b_id, alliance.id);

    // Claim-first on what was read: Active, the type, the asking org and (when minting) all four references still empty, so of
    // two agreeing at once the second matches nothing and what it minted is unwound.
    const fromType = alliance.type;
    const claim = supabase.from('org_alliances').update({
        ...NO_ASK,
        type: 'Alliance',
        ...(credentials ? {
            org_a_api_key_id: credentials.org_a_api_key_id,
            org_b_api_key_id: credentials.org_b_api_key_id,
            org_a_feed_id: credentials.org_a_feed_id,
            org_b_feed_id: credentials.org_b_feed_id,
        } : {}),
        updated_at: new Date().toISOString()
    }).eq('id', allianceId).eq('status', 'Active').eq('type', fromType).eq('ally_asked_by', partnerId);
    const { data: claimed, error } = await (credentials
        ? claim.is('org_a_api_key_id', null).is('org_b_api_key_id', null).is('org_a_feed_id', null).is('org_b_feed_id', null)
        : claim).select('id');
    const won = !error && ((claimed ?? []) as unknown[]).length > 0;
    if (!won && credentials) await rollbackProvisionedCredentials(credentials, alliance.org_a_id, alliance.org_b_id);
    handleSupabaseError({ error, message: 'Failed to update alliance type' });
    if (!won) throw allianceRefusal(orgId, 'RECORD_GONE', { allianceId });
    // Both sides' agreements start (again) unsigned: nothing flows until each side's signer signs. And
    // joint operations run both ways again (each side's own grant, in force).
    await writeUnsignedAgreements(alliance.org_a_id, alliance.org_b_id, alliance.id);
    await startJointOps(alliance.id, alliance.org_a_id, alliance.org_b_id);
    await logTypeChanged(alliance, fromType, 'Alliance', orgId, actorUserId);
    // Our signers no longer owe it; the org that asked hears it was accepted.
    await resolveRequestOwed(orgId, allianceId, byActor(actorUserId));
    await tellRequestAnswered(partnerId, { allianceId, outcome: 'accepted', sentByUserId: ask.userId });

    await broadcastToOrg(alliance.org_a_id, 'alliance_update', { allianceId, kind: 'relation' });
    await broadcastToOrg(alliance.org_b_id, 'alliance_update', { allianceId, kind: 'relation' });
}

// --- Alliance credential lifecycle ---
//
// An accepted Alliance auto-provisions a bidirectional intel feed: an api_keys row in
// each org, plus a trusted_intel_feeds row in each org holding the OTHER org's raw key.
// That makes org_alliances the SECOND place on the platform that mints a federation
// credential -- the first being the admin:config:api-gated manual path in db/system.ts --
// so both halves of its lifecycle live here together rather than inline at three sites.

/** The party + credential-reference columns the withdrawal path reads. */
export type AllianceCredentialRow = {
    id: string;
    org_a_id: string;
    org_b_id: string;
    org_a_api_key_id: string | null;
    org_b_api_key_id: string | null;
    org_a_feed_id: string | null;
    org_b_feed_id: string | null;
};

type ProvisionedCredentialIds = {
    org_a_api_key_id: string | null;
    org_b_api_key_id: string | null;
    org_a_feed_id: string | null;
    org_b_feed_id: string | null;
};

/** No feed federated -- what every standing other than 'Alliance' now provisions. */
const NO_CREDENTIALS: Readonly<ProvisionedCredentialIds> = Object.freeze({
    org_a_api_key_id: null,
    org_b_api_key_id: null,
    org_a_feed_id: null,
    org_b_feed_id: null,
});

/** Does this standing federate intel? Only a true Alliance does. */
function standingFederatesIntel(type: string | null | undefined): boolean {
    return type === 'Alliance';
}

/**
 * Mint the bidirectional feed credentials for an Alliance.
 *
 * ONLY an 'Alliance' reaches here. Accepting a 'Rivalry' or a 'Neutral' standing used to
 * run this same block, so declaring an org your rival handed that org a permanent,
 * working API key on your own intel feed -- and wrote their key into your feed poller.
 *
 * Every write is checked. None of them were: each insert dropped its error, so a failed
 * key insert wrote null into the alliance's key-id column, marked the alliance Active
 * anyway, and left the partner polling with a credential that had never been persisted.
 *
 * FOUR WRITES AND NO TRANSACTION, so a failure part-way through is UNWOUND before the
 * error propagates. An earlier version of this function simply threw, justified by a
 * comment claiming the rows left behind were "an inert orphan: its raw value existed only
 * in memory and is discarded with the throw, so nobody holds it and it authenticates
 * nobody". That was false, and the order of the writes is exactly why: keyA, keyB, then
 * feedA WHICH PERSISTS keyB, then feedB. A failure on that last write left org A holding a
 * working poller against org B's live key -- a real, one-way federation -- and since the
 * throw came before the alliance recorded the four reference ids, nothing could find it
 * again. Retrying the accept then minted a second pair alongside the first.
 *
 * Every key minted here is stamped with its alliance (`api_keys.alliance_id`; 035's party guard holds the key's org to a
 * party of it), so the feed reads it as an alliance key, never a manual one, from its first pull.
 */
async function provisionAllianceCredentials(orgAId: string, orgBId: string, allianceId: string): Promise<ProvisionedCredentialIds> {
    const created: ProvisionedCredentialIds = { ...NO_CREDENTIALS };
    try {
        const { data: profiles } = await supabase.from('org_directory_profiles')
            .select('organization_id, display_name')
            .in('organization_id', [orgAId, orgBId]);
        const nameMap = new Map((profiles || []).map((p) => [p.organization_id, p.display_name]));
        const orgAName = nameMap.get(orgAId) || 'Partner Org';
        const orgBName = nameMap.get(orgBId) || 'Partner Org';

        // Org A's key -- Org B is the party that will present it, and vice versa.
        const keyA = randomBytes(32).toString('hex');
        const { data: apiKeyA, error: keyAErr } = await supabase.from('api_keys').insert({
            organization_id: orgAId,
            alliance_id: allianceId,
            label: `Alliance: ${orgBName}`,
            key_hash: createHash('sha256').update(keyA).digest('hex')
        }).select('id').single();
        if (keyAErr || !apiKeyA) {
            log.error('alliance key provisioning failed', { organizationId: orgAId, err: keyAErr });
            throw new Error('Failed to provision alliance intel sharing');
        }
        created.org_a_api_key_id = apiKeyA.id;

        const keyB = randomBytes(32).toString('hex');
        const { data: apiKeyB, error: keyBErr } = await supabase.from('api_keys').insert({
            organization_id: orgBId,
            alliance_id: allianceId,
            label: `Alliance: ${orgAName}`,
            key_hash: createHash('sha256').update(keyB).digest('hex')
        }).select('id').single();
        if (keyBErr || !apiKeyB) {
            log.error('alliance key provisioning failed', { organizationId: orgBId, err: keyBErr });
            throw new Error('Failed to provision alliance intel sharing');
        }
        created.org_b_api_key_id = apiKeyB.id;

        const { data: settingsA } = await supabase.from('settings')
            .select('value').eq('organization_id', orgAId).eq('key', 'systemConfig').maybeSingle();
        const { data: settingsB } = await supabase.from('settings')
            .select('value').eq('organization_id', orgBId).eq('key', 'systemConfig').maybeSingle();

        const addressOf = (id: string): string => (id === THE_ORG_ID ? publicAddress() ?? '' : '');

        // Same read-side guard as getOrgTenantUrl. This is the more dangerous of
        // the two consumers: the value becomes the URL the PARTNER org's server
        // polls on a schedule, with a live bearer credential attached.
        const baseUrlA = publicAppUrlOr(settingsA?.value?.appUrl, addressOf(orgAId));
        const baseUrlB = publicAppUrlOr(settingsB?.value?.appUrl, addressOf(orgBId));

        // Each org's poller points at the OTHER org's feed and carries the OTHER org's key.
        // The partner key is encrypted at rest (AES-256-GCM, 'enc:' prefix) exactly as the
        // manual addTrustedFeed path does; the poll path (intel.ts) decryptSecret()s it.
        // Writing it raw would leave a live bearer credential in plaintext in the DB and in
        // every backup until a later sync lazily re-encrypted it.
        // Each feed names the org it polls (partner_organization_id), so a block on that partner (readBlockedSources)
        // covers the feed a re-sign reissues as it covered the first.
        const { data: feedA, error: feedAErr } = await supabase.from('trusted_intel_feeds').insert({
            organization_id: orgAId,
            partner_organization_id: orgBId,
            label: `Alliance: ${orgBName}`,
            url: `${baseUrlB}/api/query?target=feed`,
            api_key: encryptSecret(keyB)
        }).select('id').single();
        if (feedAErr || !feedA) {
            log.error('alliance feed provisioning failed', { organizationId: orgAId, err: feedAErr });
            throw new Error('Failed to provision alliance intel sharing');
        }
        created.org_a_feed_id = feedA.id;

        const { data: feedB, error: feedBErr } = await supabase.from('trusted_intel_feeds').insert({
            organization_id: orgBId,
            partner_organization_id: orgAId,
            label: `Alliance: ${orgAName}`,
            url: `${baseUrlA}/api/query?target=feed`,
            api_key: encryptSecret(keyA)
        }).select('id').single();
        if (feedBErr || !feedB) {
            log.error('alliance feed provisioning failed', { organizationId: orgBId, err: feedBErr });
            throw new Error('Failed to provision alliance intel sharing');
        }
        created.org_b_feed_id = feedB.id;

        return { ...created };
    } catch (err) {
        await rollbackProvisionedCredentials(created, orgAId, orgBId);
        throw err;
    }
}

/**
 * Unwind a provision that could not be completed or could not be RECORDED.
 *
 * Provisioning is four writes and recording the reference ids on the alliance is a fifth;
 * none of them share a transaction. Until that fifth write lands, the four rows are live
 * but anonymous -- the reference columns are the only thing tying them to an alliance, and
 * every teardown path starts from those columns. So an un-recorded provision must be
 * unwound here, or it becomes a federation nothing can withdraw.
 *
 * Keys are SOFT-revoked rather than deleted, for the same reason revocation is soft
 * everywhere else on this table: the row is the record that the credential existed. Feed
 * rows are removed outright -- a poller that was never agreed has no history worth keeping.
 *
 * BEST-EFFORT AND NEVER THROWS. It runs while another error is already propagating, and
 * masking that error would hide the cause of the failure. Anything it cannot clean up is
 * logged with its id so it can be withdrawn by hand.
 */
async function rollbackProvisionedCredentials(
    created: ProvisionedCredentialIds,
    orgAId: string,
    orgBId: string,
): Promise<void> {
    const feeds: Array<[string | null, string]> = [
        [created.org_a_feed_id, orgAId],
        [created.org_b_feed_id, orgBId],
    ];
    for (const [feedId, ownerOrgId] of feeds) {
        if (!feedId) continue;
        const { error } = await supabase.from('trusted_intel_feeds')
            .delete().eq('id', feedId).eq('organization_id', ownerOrgId);
        if (error) log.error('alliance provision rollback: feed left behind, withdraw by hand', { organizationId: ownerOrgId, feedId, err: error });
    }

    const keys: Array<[string | null, string]> = [
        [created.org_a_api_key_id, orgAId],
        [created.org_b_api_key_id, orgBId],
    ];
    for (const [keyId, ownerOrgId] of keys) {
        if (!keyId) continue;
        try {
            await revokeApiKey(keyId, ownerOrgId);
        } catch (err) {
            log.error('alliance provision rollback: key left live, revoke by hand', { organizationId: ownerOrgId, keyId, err });
        }
    }
}

/**
 * Both sides' sharing agreements for an Alliance, written `unsigned` at NEW_AGREEMENT. Neither feed serves until that
 * side's sign holder signs; the board raises "Sign what we share". A row already there (allies again after leaving)
 * starts again unsigned: signing again is a fresh signature. Runs after the alliance is recorded, so a failure is
 * logged and the alliance stands: an absent agreement serves nothing, exactly as an unsigned one does.
 */
async function writeUnsignedAgreements(orgAId: string, orgBId: string, allianceId: string): Promise<void> {
    const now = new Date().toISOString();
    const side = (organizationId: string, partnerOrgId: string) => ({
        organization_id: organizationId,
        alliance_id: allianceId,
        partner_org_id: partnerOrgId,
        send_advisories: NEW_AGREEMENT.sendAdvisories,
        send_reports: NEW_AGREEMENT.sendReports,
        send_bulletins: NEW_AGREEMENT.sendBulletins,
        send_places: NEW_AGREEMENT.sendPlaces,
        report_words: [...NEW_AGREEMENT.reportWords],
        ceiling: NEW_AGREEMENT.ceiling,
        state: 'unsigned',
        inherited: false,
        signed_by: null,
        signed_at: null,
        withdrawn_at: null,
        updated_at: now,
    });
    const { error } = await supabase.from('alliance_sharing')
        .upsert([side(orgAId, orgBId), side(orgBId, orgAId)], { onConflict: 'organization_id,alliance_id' });
    if (error) log.error('alliance agreements were not written; each reads as unsigned until signed', { allianceId, code: error.code });
}

/**
 * Signing again after a withdrawal issues NEW keys. A withdrawal tore the pair's credentials down
 * (withdrawAllianceCredentials: both keys revoked first, the feeds dropped or stripped, the four references cleared); this
 * mints a fresh pair, stamped with the alliance, and records it claim-first on the pair still an Active Alliance with all
 * four references empty, so two signers at once record one pair: the loser's is unwound and it is RECORD_GONE. The
 * agreements are the signer's to write (lib/db/alliances/sharing.ts), so none is touched here. Both orgs' Alliances
 * switches are read before a key or feed is minted into either tenant; ours off is ALLIANCES_OFF_HERE, theirs
 * ALLIANCES_OFF_THERE_SHARING, and a switch that could not be read mints nothing.
 */
export async function reissueAllianceCredentials(alliance: AllianceCredentialRow, actingOrgId: string): Promise<void> {
    if (alliance.org_a_api_key_id || alliance.org_b_api_key_id || alliance.org_a_feed_id || alliance.org_b_feed_id) return;
    const partnerId = alliance.org_a_id === actingOrgId ? alliance.org_b_id : alliance.org_a_id;
    const [mine, theirs] = await Promise.all([moduleSwitchOf(actingOrgId, 'alliances'), moduleSwitchOf(partnerId, 'alliances')]);
    if (mine === null || theirs === null) throw new Error(SHARING_SWITCH_UNREAD_WORDS);
    if (!mine) throw allianceRefusal(actingOrgId, 'ALLIANCES_OFF_HERE', { allianceId: alliance.id });
    if (!theirs) throw allianceRefusal(actingOrgId, 'ALLIANCES_OFF_THERE_SHARING', { allianceId: alliance.id });
    const credentials = await provisionAllianceCredentials(alliance.org_a_id, alliance.org_b_id, alliance.id);
    const { data: claimed, error } = await supabase.from('org_alliances').update({
        org_a_api_key_id: credentials.org_a_api_key_id,
        org_b_api_key_id: credentials.org_b_api_key_id,
        org_a_feed_id: credentials.org_a_feed_id,
        org_b_feed_id: credentials.org_b_feed_id,
        updated_at: new Date().toISOString(),
    }).eq('id', alliance.id).eq('status', 'Active').eq('type', 'Alliance')
        .is('org_a_api_key_id', null).is('org_b_api_key_id', null).is('org_a_feed_id', null).is('org_b_feed_id', null)
        .select('id');
    const won = !error && ((claimed ?? []) as unknown[]).length > 0;
    if (!won) await rollbackProvisionedCredentials(credentials, alliance.org_a_id, alliance.org_b_id);
    handleSupabaseError({ error, message: 'Failed to record the new sharing keys' });
    if (!won) throw allianceRefusal(actingOrgId, 'RECORD_GONE', { allianceId: alliance.id });
}

/**
 * An alliance that ends, or leaves Alliance, takes its agreements and terms with it: both sides' sharing rows `withdrawn`,
 * every term still proposed or in force `ended` and each proposal's owed rows closed in its receiving org
 * (lib/db/alliances/terms.ts endAllianceTerms). The rows stay as the record. Runs after the end is claimed: a failure is
 * logged, never thrown (the keys are already revoked, and termInForce and the feed both need an Active Alliance).
 */
async function endSharingAndTerms(allianceId: string, orgAId: string, orgBId: string, actingOrgId: string, actorUserId?: number | null): Promise<void> {
    const now = new Date().toISOString();
    const { error: sharingErr } = await supabase.from('alliance_sharing')
        .update({ state: 'withdrawn', withdrawn_at: now, updated_at: now })
        .eq('alliance_id', allianceId).in('organization_id', [orgAId, orgBId]).in('state', ['unsigned', 'live']);
    if (sharingErr) log.error('an ended alliance left its agreements open', { allianceId, code: sharingErr.code });
    await endAllianceTerms(allianceId, orgAId, orgBId, actingOrgId, actorUserId);
}

/** Postgres foreign_key_violation -- something still references the row we tried to delete. */
function isForeignKeyViolation(e: { code?: string } | null): boolean {
    return e?.code === '23503';
}

/**
 * Withdraw the credentials an Alliance provisioned, and clear the alliance's references
 * to them. Safe to call on a row that has none.
 *
 * STEP 1 IS THE SECURITY BOUNDARY and it runs first, unconditionally. Revoking a key is an
 * UPDATE, which no foreign key can block and which is idempotent, so both keys are dead
 * before anything that can fail is attempted. Every surviving feed row is inert from that
 * moment: the credential it carries no longer authenticates.
 *
 * The rest is hygiene, and the references are cleared LAST, only once both feeds are gone or
 * stripped: a failure anywhere before leaves them naming what is left, so a retry (the feed's
 * delete pressed again, withdraw_sharing, a dissolve) finds the pair and completes it. Cleared
 * any earlier, the pair no longer names a feed still standing: the next call short-circuited on
 * !hasCredentials, and an alliance feed's delete went round the sharing's end (12-06 verify).
 *
 * org_alliances' four credential FKs are ON DELETE SET NULL, so they never raise 23503; a feed kept for one is still tried
 * once more after the clear (step 4). It matters that they are SET NULL for a different reason: it means the old teardown's
 * four unchecked DELETEs SUCCEEDED, and every dissolution therefore HARD-deleted its api_keys rows -- destroying the record
 * of who held access and when it was withdrawn by the act of withdrawing it. That is the loss this soft revoke exists to
 * stop repeating.
 *
 * A feed row can ALSO be referenced by imported content -- intel_reports.source_feed_id and
 * warrants.source_feed_id both point here, and syncTrustedFeeds dedupes imports on that
 * column. Whether THOSE restrict is not knowable from this repo, and they are the realistic
 * source of a 23503 here. If they restrict, deleting the feed of an alliance that ever
 * imported anything is impossible -- and the old code, discarding the error, left the row
 * AND its credential in place. So a delete that stays blocked strips the credential and
 * keeps the row: the secret is gone, the provenance link survives (dropping it would
 * re-import everything that feed ever supplied), and a dissolve is never refused because
 * the alliance was actually used.
 *
 * Exported for the org-delete partner sweep (lib/db/alliances/gone.ts allianceOrgGone), which runs it on every pair of
 * the departing org before the cascade, so a partner's key is never left live to read as manual.
 */
export async function withdrawAllianceCredentials(
    alliance: AllianceCredentialRow,
    actingOrgId: string,
    actorUserId?: number | null,
): Promise<void> {
    const hasCredentials = !!(alliance.org_a_api_key_id || alliance.org_b_api_key_id
        || alliance.org_a_feed_id || alliance.org_b_feed_id);
    if (!hasCredentials) return;

    // 1. SOFT-revoke each key AS ITS OWNING ORG. The alliance is bilateral but the caller
    //    is only ever one side of it, and revokeApiKey scopes its UPDATE by
    //    organization_id -- so passing the caller's org for both would match zero rows on
    //    the partner's key and return no error, silently leaving live exactly the
    //    credential this function exists to withdraw.
    //
    //    revoked_by is stamped only on the ACTING org's own key. The partner's key was not
    //    revoked by anyone on their side, and writing this org's user id into their row
    //    would smear an identity across the tenant boundary to nobody's benefit.
    if (alliance.org_a_api_key_id) {
        await revokeApiKey(alliance.org_a_api_key_id, alliance.org_a_id,
            alliance.org_a_id === actingOrgId ? (actorUserId ?? undefined) : undefined);
    }
    if (alliance.org_b_api_key_id) {
        await revokeApiKey(alliance.org_b_api_key_id, alliance.org_b_id,
            alliance.org_b_id === actingOrgId ? (actorUserId ?? undefined) : undefined);
    }

    const clearReferences = async (): Promise<void> => {
        const { error } = await supabase.from('org_alliances')
            .update({
                org_a_api_key_id: null,
                org_b_api_key_id: null,
                org_a_feed_id: null,
                org_b_feed_id: null,
                updated_at: new Date().toISOString()
            })
            .eq('id', alliance.id);
        if (error) {
            log.error('alliance credential withdrawal: clearing references failed', { allianceId: alliance.id, err: error });
            throw new Error('Failed to withdraw alliance intel sharing');
        }
    };

    // 2. Remove the polling configs, BEFORE the references are cleared, so a failure here
    //    leaves them intact and a retry can still find these rows.
    const kept: Array<{ feedId: string; ownerOrgId: string }> = [];
    const { feedHoldsBlock } = await import('./intelSources.js');
    const dropFeed = async (feedId: string, ownerOrgId: string, partnerOrgId: string): Promise<void> => {
        // A feed a Block hides is stripped and kept, never deleted: the delete would cascade the Block away and its blocked
        // bulletins would come back to every reader. Unreadable, nothing is dropped (the withdrawal fails, retried whole).
        let blocked: boolean;
        try {
            blocked = await feedHoldsBlock(ownerOrgId, feedId, partnerOrgId);
        } catch (e) {
            log.error('alliance feed removal: its block could not be read', { organizationId: ownerOrgId, feedId, code: (e as { code?: string } | null)?.code ?? null });
            throw new Error('Failed to withdraw alliance intel sharing', { cause: e });
        }
        const { error } = blocked
            ? { error: null }
            : await supabase.from('trusted_intel_feeds').delete().eq('id', feedId).eq('organization_id', ownerOrgId);
        if (blocked || (error && isForeignKeyViolation(error))) {
            // Imported intel still points at this feed (or a Block hides it). Keep the row for provenance and
            // strip the credential instead -- the key it held is already revoked by step 1,
            // and leaving an encrypted secret at rest on a dead poller earns nothing.
            //
            // BLANKED, NOT NULLED: trusted_intel_feeds.api_key is NOT NULL, so writing null
            // raises 23502 and would turn withdrawal into a hard failure for exactly the
            // alliances that were used most. An empty string reads as "no credential"
            // everywhere it matters -- getTrustedFeeds derives `hasApiKey: !!api_key`, the
            // sync path guards on `feed.api_key ?` before decrypting, and verifyApiKey('')
            // hashes to a value no row carries.
            const { error: stripErr } = await supabase.from('trusted_intel_feeds')
                .update({ api_key: '' })
                .eq('id', feedId)
                .eq('organization_id', ownerOrgId);
            if (stripErr) {
                log.error('alliance feed neutralisation failed', { organizationId: ownerOrgId, feedId, err: stripErr });
                throw new Error('Failed to withdraw alliance intel sharing');
            }
            // Step 4 tries a kept feed's delete again; a blocked one is never tried (its Block would go with it).
            if (!blocked) kept.push({ feedId, ownerOrgId });
            return;
        }
        if (error) {
            log.error('alliance feed removal failed', { organizationId: ownerOrgId, feedId, err: error });
            throw new Error('Failed to withdraw alliance intel sharing');
        }
    };

    if (alliance.org_a_feed_id) await dropFeed(alliance.org_a_feed_id, alliance.org_a_id, alliance.org_b_id);
    if (alliance.org_b_feed_id) await dropFeed(alliance.org_b_feed_id, alliance.org_b_id, alliance.org_a_id);

    // 3. Clear the references, last: every feed of the pair is gone or stripped by now.
    await clearReferences();

    // 4. A feed kept for a 23503 is tried once more, now that the pair's own references are gone (were they ever what
    //    held it). Still held, by its imported intel, it stays as stripped: the withdrawal is complete either way.
    for (const { feedId, ownerOrgId } of kept) {
        const { error } = await supabase.from('trusted_intel_feeds').delete().eq('id', feedId).eq('organization_id', ownerOrgId);
        if (error) log.warn('alliance feed retained for provenance, credential stripped', { organizationId: ownerOrgId, feedId, code: error.code ?? null });
    }
}

/**
 * How the target answers: accept as an Alliance (mints the feed, the agreements unsigned; only a request that asked for one) or as Neutral (mints nothing).
 * The wire's `accept` boolean is retired (alliance:respond answers it in words, api/actions/alliances.ts); `true` and `false` stay this writer's own shorthand
 * for its server-side callers (the standing the request named, and a decline with no line).
 */
export type RespondAnswer = 'alliance' | 'neutral' | 'as_asked' | 'decline';

/** An accept whose two Alliances switches could not both be read: nothing was accepted. */
export const ALLIANCE_SWITCH_UNREAD_WORDS = 'Nothing was accepted: Alliances could not be checked for both orgs. Try again in a few minutes.';

export async function respondToAllianceRequest(allianceId: string, orgId: string, answer: RespondAnswer | boolean, actorUserId?: number | null, viewer?: IntelReaderSource | null) {
    const as: RespondAnswer = answer === true ? 'as_asked' : answer === false ? 'decline' : answer;
    // A decline is its own writer (claim-first, closed_reason, the optional line, the owed row resolved, the
    // requester told), with v15's refusals; respond's `accept: false` runs it with no line.
    if (as === 'decline') return declineAllianceRequest(allianceId, orgId, null, actorUserId, viewer);

    // Verify org is part of this alliance and is NOT the initiator
    const { data: alliance, error: fetchErr } = await supabase.from('org_alliances')
        .select('id, org_a_id, org_b_id, type, status, initiated_by, sent_by_user_id')
        .eq('id', allianceId)
        .maybeSingle();
    // 22P02: not a uuid, so no such row. Any other failure is a fault.
    if (fetchErr && fetchErr.code !== '22P02') handleSupabaseError({ error: fetchErr, message: 'Failed to fetch alliance' });
    // The alliance row is read by id with NO org filter (it is bilateral and neither side "owns" it), so being a party
    // is the boundary that replaces the org scope; another pair's alliance is answered as a missing one (allianceGone).
    if (!alliance || (alliance.org_a_id !== orgId && alliance.org_b_id !== orgId)) throw allianceGone(orgId, allianceId, !!alliance);
    await assertPartnerInSight(alliance, orgId, viewer);
    if (alliance.initiated_by === orgId) {
        throw new SecurityDenial('Cannot respond to own request', {
            auditEvent: 'authz.ownership.denied',
            fields: { organizationId: orgId, allianceId },
        });
    }
    if (alliance.status !== 'Pending') throw new Error('Alliance is not pending');

    // Accepted. Credentials are provisioned ONLY for a true Alliance -- a 'Rivalry' or
    // 'Neutral' standing now federates nothing. See provisionAllianceCredentials. The
    // acceptor's `as` sets the standing; accepting as Neutral mints nothing. An Alliance
    // only on a request that asked for one: its sender agreed to no other.
    if (as === 'alliance' && alliance.type !== 'Alliance') throw allianceRefusal(orgId, 'NOT_ASKED_FOR_ALLIANCE', { allianceId });
    const standing: AllianceStanding = as === 'alliance' ? 'Alliance' : as === 'neutral' ? 'Neutral' : alliance.type;
    // Alliances still on for both orgs, the requester's above all (it may have switched the module off since it asked),
    // read before anything is written. A switch that could not be read accepts nothing.
    const [mine, theirs] = await Promise.all([moduleSwitchOf(orgId, 'alliances'), moduleSwitchOf(alliance.initiated_by, 'alliances')]);
    if (mine === null || theirs === null) throw new Error(ALLIANCE_SWITCH_UNREAD_WORDS);
    if (!mine) throw allianceRefusal(orgId, 'ALLIANCES_OFF_HERE', { allianceId });
    if (!theirs) throw allianceRefusal(orgId, 'ALLIANCES_OFF_THERE', { allianceId });
    if (await orgIsOffline(alliance.initiated_by)) throw allianceRefusal(orgId, 'ORG_OFFLINE', { allianceId });
    const orgAId = alliance.org_a_id;
    const orgBId = alliance.org_b_id;
    const credentials = standingFederatesIntel(standing)
        ? await provisionAllianceCredentials(orgAId, orgBId, alliance.id)
        : { ...NO_CREDENTIALS };

    // Recording the reference ids is what makes the credentials withdrawable at all, so a failure here is not survivable:
    // unwind them rather than leave a live federation that no teardown path can reach. CLAIM-FIRST on Pending, one
    // conditional UPDATE. A decline, a withdrawal or the clock's expiry that closed the request first leaves this matching
    // nothing: the accept is refused in words and what it minted is unwound, so the row never ends Active under a closed
    // request and the requester is told one ending, not two. And only while its expiry is still ahead (stillOpenAt), so an
    // expired request the clock has not yet closed is never accepted; the accept is RECORD_GONE and what it minted is
    // unwound.
    const { data: claimed, error: recordErr } = await supabase.from('org_alliances').update({
        status: 'Active',
        type: standing,
        org_a_api_key_id: credentials.org_a_api_key_id,
        org_b_api_key_id: credentials.org_b_api_key_id,
        org_a_feed_id: credentials.org_a_feed_id,
        org_b_feed_id: credentials.org_b_feed_id,
        updated_at: new Date().toISOString()
    }).eq('id', allianceId).eq('status', 'Pending').or(stillOpenAt(new Date())).select('id');
    if (recordErr) {
        await rollbackProvisionedCredentials(credentials, orgAId, orgBId);
        log.error('alliance accept failed to record', { allianceId, err: recordErr });
        throw new Error('Failed to accept the alliance');
    }
    if (((claimed ?? []) as unknown[]).length === 0) {
        await rollbackProvisionedCredentials(credentials, orgAId, orgBId);
        throw allianceRefusal(orgId, 'RECORD_GONE', { allianceId });
    }
    // An Alliance starts with joint operations on both ways (each side's own grant, in force).
    if (standingFederatesIntel(standing)) {
        await writeUnsignedAgreements(orgAId, orgBId, alliance.id);
        await startJointOps(alliance.id, orgAId, orgBId);
    }

    const acceptedPayload = { type: standing, acceptedBy: orgId };
    await logDiplomaticEvent(orgAId, orgBId, 'alliance_accepted', orgAId === orgId ? (actorUserId ?? null) : null, acceptedPayload);
    await logDiplomaticEvent(orgBId, orgAId, 'alliance_accepted', orgBId === orgId ? (actorUserId ?? null) : null, acceptedPayload);

    // Accepted either way (any standing): our owed rows clear, named to the acceptor; the requester is told.
    await resolveRequestOwed(orgId, allianceId, byActor(actorUserId));
    await tellRequestAnswered(alliance.initiated_by, { allianceId, outcome: 'accepted', sentByUserId: alliance.sent_by_user_id ?? null });

    await broadcastToOrg(orgAId, 'alliance_update', { allianceId, kind: 'relation' });
    await broadcastToOrg(orgBId, 'alliance_update', { allianceId, kind: 'relation' });
}

export async function dissolveAlliance(allianceId: string, orgId: string, actorUserId?: number | null, viewer?: IntelReaderSource | null) {
    const { data: alliance, error: fetchErr } = await supabase.from('org_alliances')
        .select('id, org_a_id, org_b_id, type, status, org_a_api_key_id, org_b_api_key_id, org_a_feed_id, org_b_feed_id')
        .eq('id', allianceId)
        .maybeSingle();
    // 22P02: not a uuid, so no such row. Any other failure is a fault.
    if (fetchErr && fetchErr.code !== '22P02') handleSupabaseError({ error: fetchErr, message: 'Failed to fetch alliance' });
    // The alliance row is read by id with NO org filter (it is bilateral and neither side "owns" it), so being a party
    // is the boundary that replaces the org scope; another pair's alliance is answered as a missing one (allianceGone).
    if (!alliance || (alliance.org_a_id !== orgId && alliance.org_b_id !== orgId)) throw allianceGone(orgId, allianceId, !!alliance);
    await assertPartnerInSight(alliance, orgId, viewer);
    // Only an Active pair dissolves. A Pending request ends by decline, withdraw, accept or expiry, each of which
    // resolves the target's owed alliance_request rows; dissolving one closed it with none of them left to run.
    if (alliance.status !== 'Active') throw new Error('Only active alliances can be dissolved');

    // Withdraw the auto-provisioned credentials BEFORE the row is marked Dissolved. If
    // withdrawal raises, the alliance stays Active and the operator sees the failure --
    // rather than a Dissolved row sitting alongside an ex-partner who still holds a live,
    // working key on this org's intel feed.
    await withdrawAllianceCredentials(alliance, orgId, actorUserId);

    // Claim-first on Active: a racing second dissolve claims nothing and logs nothing twice. An end is a close like any
    // other (closed_reason `ended`, closed_at), and it ends the agreements and terms. And on what it read: the standing it
    // read and no credential on the row, as the withdrawal above left it. A reclassify landing between the read and the
    // claim (into Alliance it mints new references) makes the claim miss, so a Dissolved row never carries live
    // credentials no withdrawal saw; the pair stays as the reclassify left it and the dissolve is the ONE 404 (pressed
    // again, it reads the new row).
    const endedAt = new Date().toISOString();
    const { data: claimed, error: dissolveErr } = await clearingAsk((cleared) => supabase.from('org_alliances').update({
        ...cleared,
        status: 'Dissolved',
        closed_reason: 'ended',
        closed_at: endedAt,
        updated_at: endedAt
    }).eq('id', allianceId).eq('status', 'Active').eq('type', alliance.type)
        .is('org_a_api_key_id', null).is('org_b_api_key_id', null).is('org_a_feed_id', null).is('org_b_feed_id', null)
        .select('id'));
    handleSupabaseError({ error: dissolveErr, message: 'Failed to dissolve the alliance' });
    if (((claimed ?? []) as unknown[]).length === 0) throw allianceRefusal(orgId, 'RECORD_GONE', { allianceId });
    await endSharingAndTerms(allianceId, alliance.org_a_id, alliance.org_b_id, orgId, actorUserId);

    // A waiting ask to become allies went with the claim: what either org owed on the pair closes (a request's row whose
    // resolve was lost at its accept too), each in its own tenant.
    await settleAskOwed(alliance, orgId, actorUserId);

    const dissolvedPayload = { type: alliance.type, dissolvedBy: orgId };
    await logDiplomaticEvent(alliance.org_a_id, alliance.org_b_id, 'alliance_dissolved', alliance.org_a_id === orgId ? (actorUserId ?? null) : null, dissolvedPayload);
    await logDiplomaticEvent(alliance.org_b_id, alliance.org_a_id, 'alliance_dissolved', alliance.org_b_id === orgId ? (actorUserId ?? null) : null, dissolvedPayload);
    await tellStandingChanged(alliance.org_a_id === orgId ? alliance.org_b_id : alliance.org_a_id, { allianceId });

    // Soft update (status → 'Dissolved', row kept in the timeline) → plain id.
    await broadcastToOrg(alliance.org_a_id, 'alliance_update', { allianceId, kind: 'relation' });
    await broadcastToOrg(alliance.org_b_id, 'alliance_update', { allianceId, kind: 'relation' });
}
