// Branding becomes the one home of the org's face, and Our face stops being an editor. Once, at release, this moves every org:
// Branding wins every compared field, and where the profile (org_directory_profiles, what other orgs read) said something
// else, a row of the org's move record keeps the old value, who saw it change and whether Undo can put it back
// (lib/brandIdentity.ts planBrandMove decides; the screens draw the notice).
//
//   plan()   reads the four settings blobs, the profile and whether the org has a live pair; says, in words and never values,
//            what the move would change, and four censuses the operator reads before --apply: words or pictures of an
//            unpublished page that now reach other orgs, a Discord invite clients never had that now reaches them (they
//            saw only their own invite before; clientInviteOf falls back to the one invite), the name partners see
//            changing, the code partners see changing. An org already moved plans "already moved" and nothing else.
//            apply() 1. the record: none, inserted `moving` with the plan's rows and target (insert-if-absent; a lost race
//            resumes); `moving`, resumed with the STORED rows and target (never re-diffed: the profile may already hold
//            the copy); `moved`, nothing.
//            2. the page's blob gains the target (tags cleaned, recruiting, the named links, the more links, the plain About)
//               by the revision compare-and-set (lib/settingsRevCheck.ts); a lost race is a step error a re-run finishes.
//            3. the clients' invite cleared where it is the one invite, by compare-and-set on the whole small blob.
//            4. the copy written from the blobs as now stored, an unlisted row made where there was none; never the switches.
//            5. the record marked `moved` by the revision compare-and-set (closed at once when it holds nothing to show).
//
// Never writes brandingConfig (Branding wins the name and logo; the duty mode, quiet time and sounds are untouched by
// construction). While an org with a profile row has no record, or its record is `moving`, the identity save, the switch save
// and the copy refuse (lib/db/brandIdentity.ts), so nothing races the move. It drafts NO release notice (a 16.0 notice is never
// shown to a member who already acknowledged 16.0): the news rides the changelog and the notice on Branding. It cannot drop the
// server's in-process caches or send signals: after --apply they catch up within their TTLs (60 s at most).
//
// Every read and write is `.eq('organization_id', ctx.org.id)`; the profile upsert names `organization_id: ctx.org.id` with
// `onConflict: 'organization_id'`. No statement reaches another org's row. Pure imports only (the uplift's eslint block and the
// import-closure walk hold it): lib/brandIdentity.ts, lib/settingsRevCheck.ts, lib/alliances.ts.

import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UpliftStepError } from '../types.js';
import {
    directoryCopyOf, identityOf, moveRecordOf, planBrandMove,
    type BrandMoveRecord, type BrandMoveRow, type BrandMoveTarget, type CleanedTag, type DirectoryCopy, type MoveProfile,
} from '../../../brandIdentity.js';
import { nextSettingsRev, onlyAtSettingsRev, settingsBlobOf, settingsRevCheckOf, SETTINGS_REV_SELECT, type SettingsRevRow } from '../../../settingsRevCheck.js';
import { orgCodeOf } from '../../../alliances.js';

/** What an unpublished page's words do across orgs, the rule this move revisits. */
export const BRANDING_ONE_HOME_RULE = 'D-768';
/** The step's release line for ever (registry.ts). '16.0' while it ships as a 16.0.x patch; never edited after release. */
export const BRANDING_ONE_HOME_RELEASE = '16.0';
/** The tag that files the step's report: Branding is the console's. It writes no notice under it. */
export const BRANDING_ONE_HOME_MODULE = 'console';

type Bag = Record<string, unknown>;
const MOVE_KEY = 'brandingMove';
const BRAND_KEYS = ['brandingConfig', 'publicPageConfig', 'heroCardConfig', MOVE_KEY] as const;
const PROFILE_COLS = 'display_name, description, logo_url, banner_url, focus_areas, recruitment_status, discord_invite_url, rsi_org_url, is_listed';

interface ProfileRow extends MoveProfile { is_listed: boolean | null }

interface Stored {
    branding: unknown;
    page: unknown;
    hero: unknown;
    move: unknown;
}

/** The four blobs, one read (explicit columns). A failed read throws (the org is reported, nothing written). */
async function readBlobs(db: UpliftDb, organizationId: string): Promise<Stored> {
    const { data, error } = await db.from('settings').select('key, value')
        .eq('organization_id', organizationId).in('key', [...BRAND_KEYS]).limit(BRAND_KEYS.length);
    if (error) throw new UpliftStepError("could not read the org's branding settings", { cause: error });
    const by = new Map<string, unknown>();
    for (const row of (data ?? []) as Array<{ key: string; value: unknown }>) by.set(row.key, row.value);
    return { branding: by.get('brandingConfig'), page: by.get('publicPageConfig'), hero: by.get('heroCardConfig'), move: by.get(MOVE_KEY) };
}

async function readProfile(db: UpliftDb, organizationId: string): Promise<ProfileRow | null> {
    const { data, error } = await db.from('org_directory_profiles').select(PROFILE_COLS)
        .eq('organization_id', organizationId).maybeSingle();
    if (error) throw new UpliftStepError("could not read the org's directory profile", { cause: error });
    return (data ?? null) as ProfileRow | null;
}

/** Whether the org is in a live pair (Active or Pending): one row is enough. */
async function hasLivePair(db: UpliftDb, organizationId: string): Promise<boolean> {
    const { data, error } = await db.from('org_alliances').select('id')
        .or(`org_a_id.eq.${organizationId},org_b_id.eq.${organizationId}`)
        .in('status', ['Pending', 'Active'])
        .order('id', { ascending: true }).limit(1);
    if (error) throw new UpliftStepError("could not read the org's relationships", { cause: error });
    return ((data ?? []) as unknown[]).length > 0;
}

async function readRevRow(db: UpliftDb, organizationId: string, key: string): Promise<SettingsRevRow> {
    const { data, error } = await db.from('settings').select(SETTINGS_REV_SELECT)
        .eq('organization_id', organizationId).eq('key', key).maybeSingle();
    if (error) throw new UpliftStepError(`could not read the org's ${key === MOVE_KEY ? 'move record' : 'branding settings'}`, { cause: error });
    return (data ?? null) as SettingsRevRow;
}

/** One blob written over the row it read (none read: inserted only while none exists). Whether it landed. */
async function writeAtRev(write: UpliftDb, organizationId: string, key: string, row: SettingsRevRow, value: Bag): Promise<boolean> {
    const query = !row
        ? write.from('settings').upsert({ organization_id: organizationId, key, value }, { onConflict: 'organization_id,key', ignoreDuplicates: true }).select('key')
        : onlyAtSettingsRev(write.from('settings').update({ value }).eq('organization_id', organizationId).eq('key', key), settingsRevCheckOf(row)).select('key');
    const { data, error } = await query;
    if (error) throw new UpliftStepError(`could not write the org's ${key === MOVE_KEY ? 'move record' : 'branding settings'}; a re-run finishes this`, { cause: error });
    return Array.isArray(data) && data.length > 0;
}

// ── What the operator reads ───────────────────────────────────────────────────────────────────────────────────────────

const FIELD_WORDS: Record<BrandMoveRow['field'], string> = {
    name: 'the name', logo: 'the logo', banner: 'the banner', about: 'the About', tags: 'the focus tags', discord: 'the Discord invite', rsi: 'the RSI link',
};

/** A row in words, never its value. */
function rowWords(r: BrandMoveRow, hadRow: boolean): string {
    const what = FIELD_WORDS[r.field];
    if (r.kind === 'carried') return `${what} carried in from Our face`;
    if (r.kind === 'added') return `${what} added to the card other orgs see`;
    if (r.field === 'logo' && !hadRow) return "the page's plate picture replaced by the logo";
    if (r.field === 'about' && r.audiences.length === 1 && r.audiences[0] === 'page') return "the About's formatting back on the page";
    return `${what} other orgs saw replaced by Branding's`;
}

function wordsOf(rows: readonly BrandMoveRow[], cleaned: readonly CleanedTag[], target: BrandMoveTarget | null, hadRow: boolean, recruitingCarried: boolean): Pick<StepOutcome, 'carried' | 'defaulted'> {
    const rule = BRANDING_ONE_HOME_RULE;
    const defaulted: StepOutcome['defaulted'] = rows.map((r) => ({ what: rowWords(r, hadRow), rule }));
    defaulted.push(...cleaned.map(() => ({ what: 'a focus tag cleaned', rule })));
    for (const l of target?.lifted ?? []) defaulted.push({ what: `a ${l.field === 'discord' ? 'Discord' : 'RSI'} link lifted from the page's links into its own slot`, rule });
    if (target?.clearClientInvite) defaulted.push({ what: "the clients' invite cleared (the same as the one invite)", rule });
    const carried = rows.filter((r) => r.kind === 'carried').length + (recruitingCarried ? 1 : 0);
    if (recruitingCarried) defaulted.push({ what: 'recruiting carried in from Our face', rule });
    return { carried, defaulted };
}

const outcomeOf = (p: Pick<StepOutcome, 'carried' | 'defaulted'>): StepOutcome => ({ notices: [], carried: p.carried, defaulted: p.defaulted, unmatched: { count: 0, ids: [] } });

const ALREADY_MOVED: StepOutcome = Object.freeze({
    notices: [], carried: 0, defaulted: [{ what: 'Branding already moved', rule: BRANDING_ONE_HOME_RULE }], unmatched: { count: 0, ids: [] },
}) as StepOutcome;

/** The page is published: its `enabled` exactly on. */
const publishedOf = (page: unknown): boolean => settingsBlobOf(page).enabled === true;

/** The censuses (5.4), counted per org, in words. */
function censusOf(org: UpliftReadCtx['org'], profile: ProfileRow | null, copy: DirectoryCopy, published: boolean, livePair: boolean, hero: unknown): StepOutcome['defaulted'] {
    const rule = BRANDING_ONE_HOME_RULE;
    const out: StepOutcome['defaulted'] = [];
    const reachesOthers = profile?.is_listed === true || livePair;
    const carriesWords = !!copy.description || copy.focus_areas.length > 0 || !!copy.banner_url || !!copy.discord_invite_url || !!copy.rsi_org_url;
    if (!published && reachesOthers && carriesWords) out.push({ what: 'words or pictures of an unpublished page now reach other orgs', rule });
    // Clients saw only their own invite (heroCardConfig); with none, the one invite now reaches them.
    const heroInvite = settingsBlobOf(hero).discordUrl;
    if ((typeof heroInvite !== 'string' || heroInvite.trim() === '') && copy.discord_invite_url) out.push({ what: 'a Discord invite clients never had now reaches them', rule });
    if (livePair) {
        // facesOf's name before (the profile's, else the account name, else the address) against the copy's after.
        const before = (profile?.display_name ?? '').trim() || org.name || org.slug;
        if (before !== copy.display_name) out.push({ what: 'the name partners see changes', rule });
        // The code before (from the profile's RSI link, or the address) against the code after (from the RSI slot).
        const codeBefore = orgCodeOf({ slug: org.slug, rsiOrgUrl: profile?.rsi_org_url ?? null }, new Set());
        const codeAfter = orgCodeOf({ slug: org.slug, rsiOrgUrl: copy.rsi_org_url }, new Set());
        if (codeBefore !== codeAfter) out.push({ what: 'the code partners see changes', rule });
    }
    return out;
}

const recruitingCarriedOf = (profile: ProfileRow | null): boolean =>
    profile !== null && (profile.recruitment_status === 'Open' || profile.recruitment_status === 'Selective' || profile.recruitment_status === 'Closed');

// ── The step ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const brandingOneHomeStep: UpliftStep = Object.freeze({
    id: 'console.branding_one_home',
    // The v16.0 step, for ever: a 16.1 run never re-runs it (registry.ts). Run alone with --step.
    release: BRANDING_ONE_HOME_RELEASE,
    module: BRANDING_ONE_HOME_MODULE,
    rule: BRANDING_ONE_HOME_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        const org = ctx.org.id;
        if (!org) throw new Error('console.branding_one_home plan: organizationId is required');
        const stored = await readBlobs(ctx.db, org);
        if (moveRecordOf(stored.move)?.state === 'moved') return ALREADY_MOVED;
        const [profile, livePair] = await Promise.all([readProfile(ctx.db, org), hasLivePair(ctx.db, org)]);
        const published = publishedOf(stored.page);
        const plan = planBrandMove({ brandingConfig: stored.branding, publicPageConfig: stored.page, heroCardConfig: stored.hero, profile, published });
        const words = wordsOf(plan.rows, plan.cleanedTags, plan.target, plan.hadRow, recruitingCarriedOf(profile));
        return outcomeOf({ carried: words.carried, defaulted: [...words.defaulted, ...censusOf(ctx.org, profile, plan.copy, published, livePair, stored.hero)] });
    },
    async apply(ctx: UpliftWriteCtx): Promise<StepOutcome> {
        const org = ctx.org.id;
        if (!org) throw new Error('console.branding_one_home apply: organizationId is required');

        // 1. The record: inserted `moving` from the plan, or resumed as stored.
        let moveRow = await readRevRow(ctx.db, org, MOVE_KEY);
        let record: BrandMoveRecord | null = moveRecordOf(moveRow?.value);
        if (record?.state === 'moved') return ALREADY_MOVED;
        let recruitingCarried = false;
        if (!record) {
            const stored = await readBlobs(ctx.db, org);
            const profile = await readProfile(ctx.db, org);
            const plan = planBrandMove({ brandingConfig: stored.branding, publicPageConfig: stored.page, heroCardConfig: stored.hero, profile, published: publishedOf(stored.page) });
            recruitingCarried = recruitingCarriedOf(profile);
            const now = new Date().toISOString();
            const fresh: Bag = {
                version: 1, rev: 1, state: 'moving', startedAt: now, movedAt: null, dismissedAt: null,
                hadRow: plan.hadRow, rows: plan.rows, cleanedTags: plan.cleanedTags, target: plan.target,
            };
            // Inserted only while none exists; another run that got there first is resumed from what it stored.
            await writeAtRev(ctx.write, org, MOVE_KEY, null, fresh);
            moveRow = await readRevRow(ctx.db, org, MOVE_KEY);
            record = moveRecordOf(moveRow?.value);
            if (!record) throw new UpliftStepError('the move record could not be read back; a re-run finishes this');
            if (record.state === 'moved') return ALREADY_MOVED;
        }
        const target = record.target;
        if (!target) throw new UpliftStepError('the move record holds no target; a re-run cannot finish this by itself');

        // 2. The page's blob gains the target, by the revision compare-and-set.
        const pageRow = await readRevRow(ctx.db, org, 'publicPageConfig');
        const nothingToWrite = target.tags.length === 0 && target.recruiting === null && !target.discordUrl && !target.rsiUrl
            && target.links.length === 0 && !target.aboutPlain;
        if (pageRow || !nothingToWrite) {
            const page = settingsBlobOf(pageRow?.value);
            const value: Bag = {
                ...page,
                tags: target.tags, recruiting: target.recruiting, discordUrl: target.discordUrl, rsiUrl: target.rsiUrl,
                links: target.links, aboutPlain: target.aboutPlain,
                rev: nextSettingsRev(page.rev),
            };
            if (!(await writeAtRev(ctx.write, org, 'publicPageConfig', pageRow ?? null, value))) {
                throw new UpliftStepError('the public page config moved during the run; a re-run finishes this');
            }
        }

        // 3. The clients' invite cleared where it is the one invite (a small blob: the whole-value compare fits the URL).
        if (target.clearClientInvite) {
            const { data, error } = await ctx.db.from('settings').select('value').eq('organization_id', org).eq('key', 'heroCardConfig').maybeSingle();
            if (error) throw new UpliftStepError("could not read the org's client invite", { cause: error });
            const hero = (data as { value?: unknown } | null)?.value;
            const heroBag = settingsBlobOf(hero);
            if (typeof heroBag.discordUrl === 'string' && heroBag.discordUrl !== '' && heroBag.discordUrl === target.discordUrl) {
                const { data: wrote, error: writeError } = await ctx.write.from('settings').update({ value: { ...heroBag, discordUrl: '' } })
                    .eq('organization_id', org).eq('key', 'heroCardConfig')
                    .filter('value', 'eq', JSON.stringify(hero))
                    .select('key');
                if (writeError) throw new UpliftStepError("could not clear the org's client invite; a re-run finishes this", { cause: writeError });
                if (!Array.isArray(wrote) || wrote.length === 0) throw new UpliftStepError('the client invite moved during the run; a re-run finishes this');
            }
        }

        // 4. The copy, from the blobs as now stored; an unlisted row made where there was none. Never the two switches.
        const now = await readBlobs(ctx.db, org);
        const copy = directoryCopyOf(identityOf(now.branding, now.page));
        const at = new Date().toISOString();
        const made = await ctx.write.from('org_directory_profiles')
            .upsert({ organization_id: org, ...copy, is_listed: false, updated_at: at }, { onConflict: 'organization_id', ignoreDuplicates: true });
        if (made.error) throw new UpliftStepError("could not write the org's directory copy; a re-run finishes this", { cause: made.error });
        const synced = await ctx.write.from('org_directory_profiles').update({ ...copy, updated_at: at }).eq('organization_id', org);
        if (synced.error) throw new UpliftStepError("could not write the org's directory copy; a re-run finishes this", { cause: synced.error });

        // 5. Moved. A record with nothing to show is closed at once (no notice to draw, no old picture to keep).
        const latest = await readRevRow(ctx.db, org, MOVE_KEY);
        const raw = settingsBlobOf(latest?.value);
        const final = moveRecordOf(raw);
        if (!final) throw new UpliftStepError('the move record could not be read back; a re-run finishes this');
        if (final.state !== 'moved') {
            const empty = final.rows.length === 0 && final.cleanedTags.length === 0;
            const marked: Bag = { ...raw, state: 'moved', movedAt: at, ...(empty && !final.dismissedAt ? { dismissedAt: at } : {}), rev: nextSettingsRev(raw.rev) };
            if (!(await writeAtRev(ctx.write, org, MOVE_KEY, latest ?? null, marked))) {
                throw new UpliftStepError('the move record moved during the run; a re-run finishes this');
            }
        }
        const words = wordsOf(final.rows, final.cleanedTags, final.target, final.hadRow, recruitingCarried);
        return outcomeOf(words);
    },
});
