// =============================================================================
// Branding, one home: the identity's writers, other orgs' copy, the move's Undo and Done, `branding_face`
// =============================================================================
// Admin console › Branding › Identity is the ONLY place an org sets its name, logo, banner, tagline, About, focus tags,
// recruiting and public links (`admin:update_branding_identity`, admin:config:branding). They live in the two settings blobs
// (`brandingConfig`: name and logo; `publicPageConfig`: the rest) and every reader draws from there. Other orgs read a COPY
// on `org_directory_profiles`, written here from what is stored (never from a payload) after every identity write
// (syncDirectoryCopy). The two blobs are written by compare-and-set on their revision: a save lands only over the row it
// read, never filtering on the whole stored value (the About and the terms are far past what a URL carries).
//
// The move from Our face (the uplift step console.branding_one_home) records, per org with a profile row, each field Branding
// replaced, with the old value (settings key `brandingMove`, server-only). Until an org with a profile row is moved, nothing
// here writes over its profile: the identity save, the listing switches and the copy refuse in words. An org with no row is
// marked moved on first use only when the move would record nothing for it (moveHoldsNothing); one whose published page drew
// its own plate picture, whose tags need cleaning or whose links hold a Discord or RSI link waits for the step like the rest.
//
// After every Branding write: afterBrandingWrite drops the page, /orgs, document-settings and manifest caches, sends members
// `settings_update`, and, when what other orgs read changed, `alliance_update` to us and to each live pair. It never imports
// lib/db/alliances/reads (partners.ts imports system.ts, which imports this file): the live-pair read is its own query.
// Every read and write is the caller's org; no id comes from the wire.

import { randomBytes } from 'node:crypto';
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { invalidateNoticeOrgFacts } from './noticeFactsCache.js';
import { dropDocumentSettings, dropManifest, invalidatePublicOrgs, invalidatePublicPage } from './publicCaches.js';
import { nextSettingsRev, onlyAtSettingsRev, settingsBlobOf, settingsRevCheckOf, SETTINGS_REV_SELECT, type SettingsRevRow } from './settingsRev.js';
import { refusedDenial, WroteThenFailed } from '../errors.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { cleanDisplayName } from '../displayName.js';
import { sanitizeImageUrl, sanitizeImageUrlOrLocalPath } from '../imageUrl.js';
import { sanitizePublicLinkUrl } from '../linkUrl.js';
import { stripHtml, stripTagsTo } from '../textSanitize.js';
import { sanitizeTiptapJson, tryParseTiptapJson } from '../tiptapValidate.js';
import { isFaceRecruitment } from '../allianceFace.js';
import { moduleOn } from '../modules.js';
import {
    ABOUT_DOC_MAX, BRAND_MOVING_WORDS, BRAND_WORDS, DEFAULT_BRAND_ICON, IDENTITY_BOUNDS, TAG_REFUSED_RE,
    aboutDocOfPlain, aboutPlainOf, cleanTag, cleanTags, copyDifferences, directoryCopyOf, discordLinkOf, foldWords, identityOf,
    isUndoableField, moveHoldsNothing, moveRecordOf, movedWithNothingRecord, planBrandMove, rsiLinkOf, sameTags, storedLinksOf, websiteLinkOf,
    type Audience, type BrandLink, type BrandMoveRecord, type CleanedTag, type DirectoryCopy, type MoveKind, type MoveValue, type UndoableField,
} from '../brandIdentity.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'lib.db.brandIdentity' });

/** The seeded logo: a cleared logo returns to it (lib/brandIdentity.ts, shared with Identity). */
export { DEFAULT_BRAND_ICON };

/** The identity keys `admin:update_branding_identity` takes (the stored keys, camelCase): any other key is ignored. */
export const IDENTITY_PATCH_KEYS: readonly string[] = Object.freeze([
    'name', 'iconUrl', 'heroImageUrl', 'motto', 'founded', 'blurb', 'tags', 'recruiting', 'discordUrl', 'rsiUrl', 'websiteUrl', 'links',
]);
/** Of those, the ones `publicPageConfig` holds. */
export const PAGE_IDENTITY_KEYS: readonly string[] = Object.freeze([
    'heroImageUrl', 'motto', 'founded', 'blurb', 'tags', 'recruiting', 'discordUrl', 'rsiUrl', 'websiteUrl', 'links',
]);

export const BRANDING_CHANGED_WORDS = 'Someone else saved Branding at the same moment. Reload and try again.';
export const UNDO_NOTHING_WORDS = 'There is nothing from the move to put back for that.';
export const UNDO_CLOSED_WORDS = 'The move notice was closed. Set it by hand on Identity.';
export const UNDO_CHANGED_WORDS = 'This changed on Branding after the move. Set it by hand on Identity.';
export const UNDO_FIELD_WORDS = 'That is not a change the move made.';

const SAVE_TRIES = 3;
/** How often a copy is judged and written while other saves or decisions of the same org land, before the caller is told it is behind. */
const COPY_TRIES = 12;
const PAIR_PAGE = 500;
const PAIR_PAGES_MAX = 200;

type Bag = Record<string, unknown>;

function requireOrg(fn: string, organizationId: string | undefined): asserts organizationId is string {
    if (!organizationId || typeof organizationId !== 'string') throw new Error(`${fn}: organizationId is required`);
}

const conflict = (words: string, organizationId: string, clientCode = 'BRANDING_REFUSED') =>
    refusedDenial(words, { auditEvent: 'public_face.write.refused', httpStatus: 409, clientCode, fields: { organizationId } });

// ── The revision compare-and-set ────────────────────────────────────────────────────────────────────────────────

/** The settings keys written through the revision here. */
export type RevisedKey = 'brandingConfig' | 'publicPageConfig' | 'brandingMove';

/**
 * Write one settings blob over the row it read: `build` gets the stored blob (an object; none reads {}) and answers the
 * whole next value, or null for nothing to write. No row: an insert that lands only while none exists. A save that lost the
 * row to another save reads again and builds again; after SAVE_TRIES it is refused 409 in `words`, nothing written. Never a
 * filter on the stored value itself (it may hold the 24,000-character About or the terms).
 */
export async function writeSettingsBlobAtRev(
    organizationId: string,
    key: RevisedKey,
    build: (stored: Bag, found: boolean) => Bag | null | Promise<Bag | null>,
    words: string = BRANDING_CHANGED_WORDS,
): Promise<{ value: Bag; wrote: boolean }> {
    requireOrg('writeSettingsBlobAtRev', organizationId);
    for (let attempt = 0; attempt < SAVE_TRIES; attempt += 1) {
        const { data, error } = await supabase.from('settings').select(SETTINGS_REV_SELECT)
            .eq('organization_id', organizationId).eq('key', key).maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the branding settings' });
        const row = (data ?? null) as SettingsRevRow;
        const stored = settingsBlobOf(row?.value);
        const next = await build(stored, row !== null && row !== undefined);
        if (next === null) return { value: stored, wrote: false };
        const value: Bag = { ...next, rev: nextSettingsRev(stored.rev) };
        const write = !row
            ? supabase.from('settings')
                .upsert({ organization_id: organizationId, key, value }, { onConflict: 'organization_id,key', ignoreDuplicates: true })
                .select('key')
            : onlyAtSettingsRev(supabase.from('settings').update({ value })
                .eq('organization_id', organizationId)
                .eq('key', key), settingsRevCheckOf(row))
                .select('key');
        const { data: wrote, error: writeError } = await write;
        handleSupabaseError({ error: writeError, message: 'Failed to save the branding settings' });
        if (Array.isArray(wrote) && wrote.length > 0) return { value, wrote: true };
    }
    log.warn('branding: a save lost every compare-and-set to saves at the same time', { organizationId, key });
    throw conflict(words, organizationId, 'SETTINGS_CHANGED');
}

// ── Strict reads ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** org_directory_profiles as the copy and `branding_face` read it. */
interface ProfileFaceRow extends Partial<Record<keyof DirectoryCopy, unknown>> {
    is_listed: boolean | null;
    updated_at: string | null;
    accepts_diplomatic_messages: boolean | null;
}
const PROFILE_FACE_COLS = 'is_listed, updated_at, accepts_diplomatic_messages, display_name, description, logo_url, banner_url, focus_areas, recruitment_status, discord_invite_url, rsi_org_url';

async function readProfileFace(organizationId: string): Promise<ProfileFaceRow | null> {
    const { data, error } = await supabase.from('org_directory_profiles').select(PROFILE_FACE_COLS)
        .eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the directory profile' });
    return (data ?? null) as ProfileFaceRow | null;
}

/** Whether the org has a profile row. A failed read throws. */
export async function hasProfileRow(organizationId: string): Promise<boolean> {
    requireOrg('hasProfileRow', organizationId);
    const { data, error } = await supabase.from('org_directory_profiles').select('organization_id')
        .eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the directory profile' });
    return data !== null && data !== undefined;
}

/** The identity's two blobs and the move's record as stored. A failed read throws. */
async function readBrandSettings(organizationId: string): Promise<{ branding: unknown; page: unknown; move: BrandMoveRecord | null; moveRaw: unknown }> {
    const { data, error } = await supabase.from('settings').select('key, value')
        .eq('organization_id', organizationId).in('key', ['brandingConfig', 'publicPageConfig', 'brandingMove']).limit(3);
    handleSupabaseError({ error, message: 'Failed to read the branding settings' });
    const byKey = new Map(((data ?? []) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value]));
    const moveRaw = byKey.get('brandingMove');
    return { branding: byKey.get('brandingConfig'), page: byKey.get('publicPageConfig'), move: moveRecordOf(moveRaw), moveRaw };
}

/**
 * For an org with NO profile row: whether the move would record nothing for it (moveHoldsNothing on the plan for no row, the
 * page published or not), so marking it moved with nothing loses nothing. A failed read throws.
 */
async function noRowMoveHoldsNothing(organizationId: string): Promise<boolean> {
    const settings = await readBrandSettings(organizationId);
    const page = settingsBlobOf(settings.page);
    return moveHoldsNothing(planBrandMove({
        brandingConfig: settings.branding, publicPageConfig: settings.page, heroCardConfig: null, profile: null, published: page.enabled === true,
    }));
}

async function readMoveRecord(organizationId: string): Promise<BrandMoveRecord | null> {
    const { data, error } = await supabase.from('settings').select('value')
        .eq('organization_id', organizationId).eq('key', 'brandingMove').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the branding settings' });
    return moveRecordOf((data as { value?: unknown } | null)?.value);
}

// ── The move's gate ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * For an org with NO profile row only: the move's record, moved with nothing recorded and closed, written if absent (it has
 * nothing the move could record, so nothing is lost). A record already there is left exactly as stored. A failed write throws.
 */
export async function markMovedWithNothing(organizationId: string): Promise<void> {
    requireOrg('markMovedWithNothing', organizationId);
    const { error } = await supabase.from('settings')
        .upsert({ organization_id: organizationId, key: 'brandingMove', value: movedWithNothingRecord(new Date().toISOString()) },
            { onConflict: 'organization_id,key', ignoreDuplicates: true });
    handleSupabaseError({ error, message: 'Failed to save the branding settings' });
}

/**
 * Whether the move lets this org's identity, copy and switches be written (2.1 step 1): moved, go on; moving, refused; no
 * record, refused when the org has a profile row or the move would record something for it (the step alone records it), else
 * marked moved with nothing and go on.
 */
export async function assertBrandingMoved(organizationId: string): Promise<void> {
    requireOrg('assertBrandingMoved', organizationId);
    const record = await readMoveRecord(organizationId);
    if (record?.state === 'moved') return;
    if (record?.state === 'moving' || await hasProfileRow(organizationId) || !(await noRowMoveHoldsNothing(organizationId))) {
        throw conflict(BRAND_MOVING_WORDS, organizationId, 'BRANDING_MOVING');
    }
    await markMovedWithNothing(organizationId);
    // Judged again on what is stored now: the step may have recorded the org in between.
    const again = await readMoveRecord(organizationId);
    if (again?.state !== 'moved') throw conflict(BRAND_MOVING_WORDS, organizationId, 'BRANDING_MOVING');
}

// ── Other orgs' copy ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Write other orgs' copy (org_directory_profiles' identity columns) from the blobs as STORED: nothing when no column differs,
 * or, with no row, an unlisted row (a 23505 race is judged again as it stands). Never the two switches or the typed count. Refused
 * while the move has not recorded an existing profile. Two saves at once: every column goes in one write, over
 * the row as it was read and no other, everything is read again for each try, and a write is followed by one more look, so the copy
 * that stays was judged by what is stored. Reads the row first, the settings last: a write that lands over that
 * row is never older than the row. Answers whether anything others see changed; throws when it never came to rest.
 */
export async function syncDirectoryCopy(organizationId: string): Promise<boolean> {
    requireOrg('syncDirectoryCopy', organizationId);
    let changed = false;
    for (let i = 0; i < COPY_TRIES; i += 1) {
        const row = await readProfileFace(organizationId);
        const settings = await readBrandSettings(organizationId);
        if (row && settings.move?.state !== 'moved') throw conflict(BRAND_MOVING_WORDS, organizationId, 'BRANDING_MOVING');
        const copy = directoryCopyOf(identityOf(settings.branding, settings.page));
        if (!row) {
            const { error } = await supabase.from('org_directory_profiles')
                .insert({ organization_id: organizationId, ...copy, is_listed: false, updated_at: new Date().toISOString() });
            if (error && (error as { code?: string }).code !== '23505') handleSupabaseError({ error, message: 'Failed to update the directory profile' });
            changed = changed || !error;
            continue;
        }
        const wrote = await updateCopy(organizationId, copy, row);
        if (wrote === 'nothing') return changed;
        changed = changed || wrote === 'seen';
    }
    throw new Error('The directory profile changed at every try');
}

/** The whole copy, over the row as it was read. `lost`: the row moved meanwhile and nothing was written. */
async function updateCopy(organizationId: string, copy: DirectoryCopy, row: ProfileFaceRow): Promise<'nothing' | 'seen' | 'lost'> {
    const differing = copyDifferences(row, copy);
    if (differing.length === 0) return 'nothing';
    // Always later than the stamp it replaces, so no two states of the row share one.
    const at = new Date(Math.max(Date.now(), row.updated_at === null ? 0 : Date.parse(row.updated_at) + 1)).toISOString();
    const write = supabase.from('org_directory_profiles').update({ ...copy, updated_at: at }).eq('organization_id', organizationId);
    const { data, error } = await (row.updated_at === null ? write.is('updated_at', null) : write.eq('updated_at', row.updated_at)).select('organization_id');
    handleSupabaseError({ error, message: 'Failed to update the directory profile' });
    return (data ?? []).length > 0 ? 'seen' : 'lost';
}

/**
 * The seeder's half (a new org, and both repairs' re-seed): with NO profile row, the moved record and the copy row (unlisted),
 * each written only if absent; with a row, or where the move would record something (moveHoldsNothing), neither, so a repair
 * never marks an unmoved org moved. Never throws (the seed logs and goes on; an org left without either is marked on its first
 * identity save, or by the step).
 */
export async function seedBrandingCopy(organizationId: string): Promise<void> {
    requireOrg('seedBrandingCopy', organizationId);
    try {
        if (await hasProfileRow(organizationId)) return;
        if (!(await readMoveRecord(organizationId)) && !(await noRowMoveHoldsNothing(organizationId))) return;
        await markMovedWithNothing(organizationId);
        const settings = await readBrandSettings(organizationId);
        if (settings.move?.state !== 'moved') return;
        const copy = directoryCopyOf(identityOf(settings.branding, settings.page));
        const { error } = await supabase.from('org_directory_profiles')
            .upsert({ organization_id: organizationId, ...copy, is_listed: false, updated_at: new Date().toISOString() },
                { onConflict: 'organization_id', ignoreDuplicates: true });
        if (error) log.warn('seed: the directory copy could not be written', { organizationId, code: (error as { code?: string }).code ?? null });
    } catch (err) {
        log.warn('seed: the branding move record or copy could not be written', { organizationId, code: (err as { code?: unknown } | null)?.code ?? null });
    }
}

// ── After every Branding write ─────────────────────────────────────────────────────────────────────────────────────────

/** The orgs in our live pairs (Active and Pending), keyset by id, pages of PAIR_PAGE. A failed read throws. */
async function livePartnersOf(organizationId: string): Promise<string[]> {
    const out = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; ; page += 1) {
        if (page >= PAIR_PAGES_MAX) throw new Error('livePartnersOf: the relationships did not end');
        let q = supabase.from('org_alliances').select('id, org_a_id, org_b_id')
            .or(`org_a_id.eq.${organizationId},org_b_id.eq.${organizationId}`).in('status', ['Pending', 'Active']);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAIR_PAGE);
        handleSupabaseError({ error, message: 'Failed to read the relationships' });
        const rows = (data ?? []) as Array<{ id: string; org_a_id: string; org_b_id: string }>;
        if (rows.length === 0) return [...out];
        for (const p of rows) {
            if (p.org_a_id === organizationId && p.org_b_id !== organizationId) out.add(p.org_b_id);
            else if (p.org_b_id === organizationId && p.org_a_id !== organizationId) out.add(p.org_a_id);
        }
        cursor = rows[rows.length - 1].id;
    }
}

/**
 * After every Branding write (identity, colour, link preview, the client invite, legal, sounds, the public page, the listing
 * switches, Undo, Done): the page, /orgs, document-settings and manifest caches dropped, members told to re-read `main`;
 * and when what other orgs read changed (`partners`: the copy changed, or the card's listing moved), `alliance_update
 * { kind: 'profile' }` to us and `{ kind: 'partner_face' }` to each org in a live pair. The payloads name no org. Best effort:
 * a failed read or send is logged with ids only and never fails the save.
 */
export async function afterBrandingWrite(organizationId: string, opts: { partners: boolean }): Promise<void> {
    requireOrg('afterBrandingWrite', organizationId);
    invalidatePublicPage(organizationId);
    invalidatePublicOrgs();
    dropDocumentSettings(organizationId);
    dropManifest(organizationId);
    invalidateNoticeOrgFacts(organizationId);
    try {
        await broadcastToOrg(organizationId, 'settings_update', {});
        if (!opts.partners) return;
        await broadcastToOrg(organizationId, 'alliance_update', { kind: 'profile' });
        for (const other of await livePartnersOf(organizationId)) {
            await broadcastToOrg(other, 'alliance_update', { kind: 'partner_face' });
        }
    } catch (err) {
        log.warn('branding: partners could not be told of the new face', { organizationId, code: (err as { code?: unknown } | null)?.code ?? null });
    }
}

// ── The identity save ──────────────────────────────────────────────────────────────────────────────────────────────────

const bad = (words: string) => new BadRequest(words);
const isNothing = (v: unknown) => v === undefined || v === null || v === '';

function nameOf(raw: unknown, stored: unknown, undo: boolean): string {
    if (typeof raw === 'string' && typeof stored === 'string' && raw === stored) return stored;
    const name = cleanDisplayName(raw, 200);
    if (!name) throw bad(BRAND_WORDS.nameRequired);
    if (name.length > (undo ? IDENTITY_BOUNDS.nameUndoMax : IDENTITY_BOUNDS.nameMax)) throw bad(BRAND_WORDS.nameLong);
    return name;
}

function iconOf(raw: unknown, stored: unknown): string {
    if (isNothing(raw)) return DEFAULT_BRAND_ICON;
    if (typeof raw === 'string' && raw === stored) return raw;
    const url = sanitizeImageUrlOrLocalPath(raw);
    if (!url) throw bad(BRAND_WORDS.logo);
    return url;
}

function bannerOf(raw: unknown): string {
    if (isNothing(raw)) return '';
    const url = sanitizeImageUrl(raw);
    if (!url) throw bad(BRAND_WORDS.banner);
    return url;
}

function foundedOf(raw: unknown): number | null {
    if (isNothing(raw)) return null;
    const n = typeof raw === 'number' ? raw : (typeof raw === 'string' && /^\d{1,5}$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN);
    if (!Number.isInteger(n) || n < IDENTITY_BOUNDS.foundedMin || n > IDENTITY_BOUNDS.foundedMax) throw bad(BRAND_WORDS.founded);
    return n;
}

/** The About as stored (a sanitised `minimal` document, or legacy plain text) and its plain copy. */
function aboutOf(raw: unknown): { blurb: string; plain: string } {
    if (isNothing(raw)) return { blurb: '', plain: '' };
    if (typeof raw !== 'string') throw bad(BRAND_WORDS.aboutHeavy);
    const parsed = tryParseTiptapJson(raw);
    let blurb: string;
    if (parsed) {
        let cleaned: unknown;
        try {
            cleaned = sanitizeTiptapJson(parsed, 'minimal');
        } catch {
            throw bad(BRAND_WORDS.aboutHeavy);
        }
        blurb = JSON.stringify(cleaned);
        if (blurb.length > ABOUT_DOC_MAX) throw bad(BRAND_WORDS.aboutHeavy);
    } else {
        blurb = stripHtml(raw, ABOUT_DOC_MAX);
    }
    const plain = aboutPlainOf(blurb);
    if (plain.length > IDENTITY_BOUNDS.aboutMax) throw bad(BRAND_WORDS.aboutLong);
    return { blurb, plain };
}

function tagsOf(raw: unknown): string[] {
    if (isNothing(raw)) return [];
    if (!Array.isArray(raw)) throw bad(BRAND_WORDS.tagRefused);
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        if (typeof item !== 'string') throw bad(BRAND_WORDS.tagRefused);
        if (TAG_REFUSED_RE.test(item)) throw bad(BRAND_WORDS.tagRefused);
        const folded = item.replace(/\s+/g, ' ').trim();
        if (folded.length > IDENTITY_BOUNDS.tagLengthMax) throw bad(BRAND_WORDS.tagLong);
        const tag = cleanTag(item);
        if (!tag || seen.has(tag.toLowerCase())) continue;
        seen.add(tag.toLowerCase());
        out.push(tag);
    }
    if (out.length > IDENTITY_BOUNDS.tagsMax) throw bad(BRAND_WORDS.tagsMany);
    return out;
}

function namedLinkOf(raw: unknown, test: (u: unknown) => string | null, words: string): string {
    if (isNothing(raw)) return '';
    const url = test(raw);
    if (!url) throw bad(words);
    return url;
}

/** The more links: at most 7 when changed (a list the move left longer is kept while it is sent back unchanged). */
function linksOf(raw: unknown, stored: unknown): BrandLink[] {
    if (isNothing(raw)) return [];
    if (!Array.isArray(raw)) throw bad(BRAND_WORDS.link);
    const out: BrandLink[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw bad(BRAND_WORDS.link);
        const l = item as Bag;
        const url = sanitizePublicLinkUrl(l.url);
        const label = stripHtml(l.label, IDENTITY_BOUNDS.linkLabelMax);
        if (!url || !label) throw bad(BRAND_WORDS.link);
        const id = typeof l.id === 'string' && l.id ? l.id.slice(0, 64) : `lnk_${randomBytes(6).toString('base64url')}`;
        const icon = typeof l.icon === 'string' ? stripTagsTo(l.icon, 40) : '';
        out.push(icon ? { id, label, url, icon } : { id, label, url });
    }
    if (out.length > IDENTITY_BOUNDS.moreLinksMax) {
        const kept = storedLinksOf(stored);
        const same = kept.length === out.length && kept.every((k, i) => k.url === out[i].url && k.label === out[i].label && (k.icon ?? '') === (out[i].icon ?? ''));
        if (!same) throw bad(BRAND_WORDS.linksMany);
    }
    return out;
}

/** The page's identity keys a patch carries, validated (400 in words per field). */
function pagePatchOf(patch: Bag, storedPage: Bag): { values: Bag; about: { blurb: string; plain: string } | null } {
    const values: Bag = {};
    let about: { blurb: string; plain: string } | null = null;
    if ('heroImageUrl' in patch) values.heroImageUrl = bannerOf(patch.heroImageUrl);
    if ('motto' in patch) values.motto = stripHtml(patch.motto, IDENTITY_BOUNDS.mottoMax);
    if ('founded' in patch) values.founded = foundedOf(patch.founded);
    if ('blurb' in patch) {
        about = aboutOf(patch.blurb);
        values.blurb = about.blurb;
    }
    if ('tags' in patch) values.tags = tagsOf(patch.tags);
    if ('recruiting' in patch) {
        const r = patch.recruiting;
        if (isNothing(r)) values.recruiting = null;
        else if (isFaceRecruitment(r)) values.recruiting = r;
        else throw bad(BRAND_WORDS.recruiting);
    }
    if ('discordUrl' in patch) values.discordUrl = namedLinkOf(patch.discordUrl, discordLinkOf, BRAND_WORDS.discord);
    if ('rsiUrl' in patch) values.rsiUrl = namedLinkOf(patch.rsiUrl, rsiLinkOf, BRAND_WORDS.rsi);
    if ('websiteUrl' in patch) values.websiteUrl = namedLinkOf(patch.websiteUrl, websiteLinkOf, BRAND_WORDS.website);
    if ('links' in patch) values.links = linksOf(patch.links, storedPage.links);
    return { values, about };
}

export interface BrandIdentitySaved {
    ok: true;
    /** Whether other orgs' copy changed (partners were told). */
    copyChanged: boolean;
}

/**
 * `admin:update_branding_identity` (admin:config:branding): any subset of the identity, from the allowlist (other keys
 * ignored). A key absent is unchanged; '' or null clears it where the bound allows (a cleared logo returns to the seeded one;
 * the name cannot be cleared). The page's blob, then the name and logo, then other orgs' copy, each by its own write; a
 * failure after an earlier write landed is said in words (WroteThenFailed). `undo` lets a name up to 80 through (Undo only).
 */
export async function saveBrandIdentity(organizationId: string, patchIn: unknown, opts: { undo?: boolean } = {}): Promise<BrandIdentitySaved> {
    requireOrg('saveBrandIdentity', organizationId);
    if (!patchIn || typeof patchIn !== 'object' || Array.isArray(patchIn)) throw bad('Nothing to save.');
    const patch: Bag = {};
    for (const k of IDENTITY_PATCH_KEYS) if (Object.hasOwn(patchIn, k)) patch[k] = (patchIn as Bag)[k];

    await assertBrandingMoved(organizationId);

    // Every field judged before anything is written (the blobs as stored, for the unchanged name, logo and links).
    const stored = await readBrandSettings(organizationId);
    const storedBranding = settingsBlobOf(stored.branding);
    const storedPage = settingsBlobOf(stored.page);
    const brandValues: Bag = {};
    if ('name' in patch) brandValues.name = nameOf(patch.name, storedBranding.name, opts.undo === true);
    if ('iconUrl' in patch) brandValues.iconUrl = iconOf(patch.iconUrl, storedBranding.iconUrl);
    const { values: pageValues } = pagePatchOf(patch, storedPage);

    let pageWrote = false;
    if (Object.keys(pageValues).length > 0) {
        const result = await writeSettingsBlobAtRev(organizationId, 'publicPageConfig', (page) => {
            const next: Bag = { ...page, ...pageValues };
            next.aboutPlain = aboutPlainOf(typeof next.blurb === 'string' ? next.blurb : '');
            return next;
        });
        pageWrote = result.wrote;
    }

    const brandChanged = Object.entries(brandValues).some(([k, v]) => storedBranding[k] !== v);
    if (brandChanged) {
        try {
            await writeSettingsBlobAtRev(organizationId, 'brandingConfig', (branding) => ({ ...branding, ...brandValues }));
        } catch (err) {
            if (pageWrote) {
                log.warn('branding: the page saved, the name and logo did not', { organizationId });
                throw new WroteThenFailed('The page saved, the name and logo did not. Save again.', 'BRANDING_PART_SAVED');
            }
            throw err;
        }
    }

    let copyChanged: boolean;
    try {
        copyChanged = await syncDirectoryCopy(organizationId);
    } catch (err) {
        log.warn('branding: the identity saved, other orgs\' copy did not', { organizationId, code: (err as { code?: unknown } | null)?.code ?? null });
        await afterBrandingWrite(organizationId, { partners: false });
        throw new WroteThenFailed('Saved. Partner orgs still see the old card. Press Update on Identity.', 'BRANDING_COPY_BEHIND');
    }
    await afterBrandingWrite(organizationId, { partners: copyChanged });
    return { ok: true, copyChanged };
}

// ── The move's Undo and Done ───────────────────────────────────────────────────────────────────────────────────────────

/** Whether the Branding value is still the one the move kept, compared as the move compared it. */
function stillKept(field: UndoableField, branding: unknown, page: unknown, kept: MoveValue): boolean {
    const id = identityOf(branding, page);
    const copy = directoryCopyOf(id);
    switch (field) {
        case 'name': return copy.display_name === kept;
        case 'logo': return copy.logo_url === kept || id.iconUrl === kept;
        case 'banner': return (id.heroImageUrl || '') === (kept ?? '');
        case 'about': return foldWords(aboutPlainOf(id.about)) === foldWords(typeof kept === 'string' ? kept : '');
        case 'tags': return sameTags(cleanTags(id.tags).tags, Array.isArray(kept) ? kept : []);
        case 'discord': return id.discordUrl === (kept ?? '');
        case 'rsi': return id.rsiUrl === (kept ?? '');
    }
}

/**
 * Whether Branding already holds what this row's Undo writes: a put-back that landed before its row was marked (the copy or
 * the mark failed after the write). Compared as the save stores it: the About by its plain words, the tags cleaned.
 */
function holdsOld(field: UndoableField, branding: unknown, page: unknown, old: MoveValue): boolean {
    const id = identityOf(branding, page);
    switch (field) {
        case 'name': return typeof old === 'string' && foldWords(id.name) === foldWords(old);
        case 'about': return foldWords(aboutPlainOf(id.about)) === foldWords(aboutPlainOf(typeof old === 'string' ? old : ''));
        case 'tags': return sameTags(cleanTags(id.tags).tags, cleanTags(Array.isArray(old) ? old : []).tags);
        default: return stillKept(field, branding, page, old);
    }
}

/** The row marked undone (nothing written when the notice has no such row left to mark). Throws when the write fails. */
async function markUndone(organizationId: string, field: UndoableField): Promise<void> {
    await writeSettingsBlobAtRev(organizationId, 'brandingMove', (raw) => {
        const now = moveRecordOf(raw);
        if (!now) return null;
        const rows = Array.isArray(raw.rows) ? raw.rows as Bag[] : [];
        let marked = false;
        const next = rows.map((r) => {
            if (marked || r?.field !== field || typeof r.undoneAt === 'string') return r;
            marked = true;
            return { ...r, undoneAt: new Date().toISOString() };
        });
        return marked ? { ...raw, rows: next } : null;
    });
}

/** The identity patch that puts the old value back (through every bound of the save). */
function undoPatchOf(field: UndoableField, old: MoveValue): Bag {
    const text = typeof old === 'string' ? old : '';
    switch (field) {
        case 'name': return { name: text };
        case 'logo': return { iconUrl: text };
        case 'banner': return { heroImageUrl: text };
        case 'about': return { blurb: tryParseTiptapJson(text) ? text : aboutDocOfPlain(text) };
        // 035's fold copied page tags in without the character rule: cleaned here, never refused for good.
        case 'tags': return { tags: cleanTags(Array.isArray(old) ? old : []).tags };
        case 'discord': return { discordUrl: text };
        case 'rsi': return { rsiUrl: text };
    }
}

/**
 * `admin:undo_branding_move { field }` (admin:config:branding): the value from before the move put back on Branding, through
 * the identity save's bounds, then the row marked undone. Refused in words when there is nothing to put back, the notice was
 * closed, or the value changed on Branding since. Ours alone: the record, the row and the write are this org's.
 */
export async function undoBrandingMove(organizationId: string, field: unknown): Promise<{ ok: true; field: UndoableField }> {
    requireOrg('undoBrandingMove', organizationId);
    if (!isUndoableField(field)) throw bad(UNDO_FIELD_WORDS);
    const stored = await readBrandSettings(organizationId);
    const record = stored.move;
    if (!record) throw conflict(UNDO_NOTHING_WORDS, organizationId);
    if (record.dismissedAt) throw conflict(UNDO_CLOSED_WORDS, organizationId);
    const row = record.rows.find((r) => r.field === field);
    if (!row || row.kind !== 'replaced' || !row.undoable || row.undoneAt) throw conflict(UNDO_NOTHING_WORDS, organizationId);
    if (!stillKept(field, stored.branding, stored.page, row.kept)) {
        // An earlier Undo whose value landed but whose row was never marked: this one only marks it, so the notice can say
        // "Put back." rather than offer an Undo it would refuse. A value changed by hand since is refused as before.
        if (!holdsOld(field, stored.branding, stored.page, row.old)) throw conflict(UNDO_CHANGED_WORDS, organizationId);
        await markUndone(organizationId, field);
        return { ok: true, field };
    }

    try {
        await saveBrandIdentity(organizationId, undoPatchOf(field, row.old), { undo: true });
    } catch (err) {
        // Branding holds the old value and only the copy other orgs read is behind: the row is put back all the same, and the
        // words say what is still owed (Update their copy on Identity).
        if (err instanceof WroteThenFailed && err.clientCode === 'BRANDING_COPY_BEHIND') {
            await markUndone(organizationId, field).catch(() => log.warn('branding: an Undo was put back but its row could not be marked', { organizationId, field }));
        }
        throw err;
    }

    try {
        await markUndone(organizationId, field);
    } catch (err) {
        log.warn('branding: an Undo was put back but its row could not be marked', { organizationId, field });
        throw new WroteThenFailed('Put back. The notice could not be updated: reload the page.');
    }
    return { ok: true, field };
}

/**
 * `admin:dismiss_branding_move` (admin:config:branding): the notice closed (`dismissedAt`). It ends every Undo, and from then
 * on the media clean-up no longer keeps the move's old pictures. The record itself stays stored.
 */
export async function dismissBrandingMove(organizationId: string): Promise<{ ok: true }> {
    requireOrg('dismissBrandingMove', organizationId);
    const result = await writeSettingsBlobAtRev(organizationId, 'brandingMove', (raw) => {
        const record = moveRecordOf(raw);
        if (!record) throw conflict(UNDO_NOTHING_WORDS, organizationId);
        if (record.state !== 'moved') throw conflict(BRAND_MOVING_WORDS, organizationId, 'BRANDING_MOVING');
        if (record.dismissedAt) return null;
        return { ...raw, dismissedAt: new Date().toISOString() };
    });
    if (result.wrote) await afterBrandingWrite(organizationId, { partners: false });
    return { ok: true };
}

// ── The read: `branding_face` ──────────────────────────────────────────────────────────────────────────────────────────

export interface BrandingFaceMoveRow {
    field: UndoableField;
    kind: MoveKind;
    old: MoveValue;
    audiences: Audience[];
    canUndo: boolean;
    undone: boolean;
}

export interface BrandingFace {
    listing: { alliancesOn: boolean; cardListed: boolean; acceptsApproaches: boolean };
    memberCount: number | null;
    /** The stored copy differs from what the blobs say (a copy write that failed after a save). */
    copyBehind: boolean;
    move: null | {
        state: 'moving' | 'moved';
        movedAt: string | null;
        dismissed: boolean;
        rows: BrandingFaceMoveRow[];
        cleanedTags: CleanedTag[];
    };
}

/** An old value as it may leave the server: pictures and links re-checked, words as recorded. */
function oldOut(field: UndoableField, old: MoveValue): MoveValue {
    if (old === null) return null;
    if (field === 'logo' || field === 'banner') return sanitizeImageUrl(old);
    if (field === 'discord' || field === 'rsi') return sanitizePublicLinkUrl(old);
    return old;
}

export async function readBrandingFace(organizationId: string): Promise<BrandingFace> {
    requireOrg('readBrandingFace', organizationId);
    const orgRead = async () => {
        const { data, error } = await supabase.from('organizations').select('slug, member_count, features')
            .eq('id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the org' });
        if (!data) throw new Error('Failed to read the org');
        return data as { slug: string | null; member_count: number | null; features: unknown };
    };
    const [settings, row, org] = await Promise.all([readBrandSettings(organizationId), readProfileFace(organizationId), orgRead()]);
    const features = (org.features && typeof org.features === 'object' && !Array.isArray(org.features) ? org.features : {}) as Record<string, { enabled?: boolean } | undefined>;
    const record = settings.move;
    const copy = directoryCopyOf(identityOf(settings.branding, settings.page));
    const memberCount = typeof org.member_count === 'number' && Number.isSafeInteger(org.member_count) ? org.member_count : null;
    return {
        listing: {
            alliancesOn: moduleOn(features, 'alliances'),
            cardListed: row?.is_listed === true,
            acceptsApproaches: row?.accepts_diplomatic_messages === true,
        },
        memberCount,
        copyBehind: row !== null && record?.state === 'moved' && copyDifferences(row, copy).length > 0,
        move: record && !record.dismissedAt
            ? {
                state: record.state,
                movedAt: record.movedAt,
                dismissed: false,
                rows: record.rows.map((r) => ({
                    field: r.field,
                    kind: r.kind,
                    old: oldOut(r.field, r.old),
                    audiences: r.audiences,
                    canUndo: r.kind === 'replaced' && r.undoable && r.undoneAt === null,
                    undone: r.undoneAt !== null,
                })),
                cleanedTags: record.cleanedTags,
            }
            : null,
    };
}
