import type { BrandingConfig, PublicPageConfig } from '../../../../../types';
import {
    ABOUT_DOC_MAX, AUDIENCES, BRAND_WORDS, FIELD_AUDIENCES, IDENTITY_BOUNDS, TAG_CONTROL_RE, TAG_REFUSED_RE, aboutPlainOf, cleanTag,
    discordLinkOf, identityOf, isUndoableField, rsiLinkOf, websiteLinkOf,
    type Audience, type BrandField, type BrandLink, type BrandRecruiting, type CleanedTag, type MoveKind, type MoveValue, type UndoableField,
} from '../../../../../lib/brandIdentity';
import { sanitizeImageUrl, sanitizeImageUrlOrLocalPath } from '../../../../../lib/imageUrl';
import { sanitizePublicLinkUrl } from '../../../../../lib/linkUrl';
import type { ConsolePageId } from '../../../../../lib/adminConsole/pages';

// =============================================================================
// Branding › Identity's pure parts: the identity as the page edits it, what its one save sends, what is wrong with a changed
// field (the server's own words, BRAND_WORDS), which audiences a change reaches (FIELD_AUDIENCES), our code as partners see it,
// the `branding_face` read landed, and the move notice's words. No React.
// =============================================================================

/** The identity as Identity edits it: every field a string or a list, Founded as typed. */
export interface IdentityDraft {
    name: string;
    iconUrl: string;
    heroImageUrl: string;
    motto: string;
    founded: string;
    tags: string[];
    /** The About as stored: a Tiptap document as a string, or legacy plain text. */
    blurb: string;
    recruiting: BrandRecruiting | null;
    discordUrl: string;
    rsiUrl: string;
    websiteUrl: string;
    links: BrandLink[];
}
export type IdentityKey = keyof IdentityDraft;

/** The draft's keys in the order the page draws them. */
export const IDENTITY_KEYS: readonly IdentityKey[] = [
    'heroImageUrl', 'iconUrl', 'name', 'motto', 'founded', 'tags', 'recruiting', 'blurb', 'discordUrl', 'rsiUrl', 'websiteUrl', 'links',
];

export function identityDraftOf(brandingConfig: BrandingConfig | undefined, publicPageConfig: PublicPageConfig | undefined): IdentityDraft {
    const id = identityOf(brandingConfig, publicPageConfig);
    return {
        name: id.name, iconUrl: id.iconUrl, heroImageUrl: id.heroImageUrl, motto: id.motto,
        founded: id.founded === null ? '' : String(id.founded),
        tags: id.tags, blurb: id.about, recruiting: id.recruiting,
        discordUrl: id.discordUrl, rsiUrl: id.rsiUrl, websiteUrl: id.websiteUrl, links: id.links,
    };
}

/** Two lists equal item by item (tags, or links by label, address and icon). */
export function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
    if (a.length !== b.length) return false;
    return a.every((x, i) => JSON.stringify(x) === JSON.stringify(b[i]));
}

/** The field of the wall (FIELD_AUDIENCES) each draft key is. */
export const FIELD_OF_KEY: Readonly<Record<IdentityKey, BrandField>> = Object.freeze({
    name: 'name', iconUrl: 'logo', heroImageUrl: 'banner', motto: 'tagline', founded: 'founded', tags: 'tags', blurb: 'about',
    recruiting: 'recruiting', discordUrl: 'discord', rsiUrl: 'rsi', websiteUrl: 'website', links: 'links',
});

/** Each field's name, as the save bar and the wall say it. */
export const FIELD_WORDS: Readonly<Record<BrandField, string>> = Object.freeze({
    name: 'Name', logo: 'Logo', banner: 'Banner', tagline: 'Tagline', founded: 'Founded', tags: 'Focus tags', recruiting: 'Recruiting',
    about: 'About', discord: 'Discord invite', rsi: 'RSI org page', website: 'Website', links: 'More links', colour: 'Colour', ground: 'Ground',
});

/** Who each audience is, inside a sentence ("reaches the public page, other orgs and link previews"). */
const AUDIENCE_IN_WORDS: Readonly<Record<Audience, string>> = Object.freeze({
    page: 'the public page', clients: 'clients', members: 'members', discord: 'Discord', preview: 'link previews',
});

/** The fields a draft changes, in the page's order: the identity's, then the colour and the ground. */
export function changedFields(identity: ReadonlySet<IdentityKey>, theme: ReadonlySet<'accent' | 'surface'>): BrandField[] {
    const out: BrandField[] = IDENTITY_KEYS.filter((k) => identity.has(k)).map((k) => FIELD_OF_KEY[k]);
    if (theme.has('accent')) out.push('colour');
    if (theme.has('surface')) out.push('ground');
    return out;
}

/** Every audience the fields reach, in the wall's order. */
export function audiencesOf(fields: readonly BrandField[]): Audience[] {
    const reached = new Set<Audience>(fields.flatMap((f) => FIELD_AUDIENCES[f]));
    return AUDIENCES.filter((a) => reached.has(a));
}

const listWords = (items: readonly string[]): string =>
    items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/** "About · reaches the public page, other orgs and link previews"; several fields name the count. */
export function reachWords(fields: readonly BrandField[]): string {
    if (fields.length === 0) return '';
    const who = listWords(audiencesOf(fields).map((a) => AUDIENCE_IN_WORDS[a]));
    const what = fields.length === 1 ? FIELD_WORDS[fields[0]] : `${fields.length} changes`;
    return `${what} · reaches ${who}`;
}

/** "n unsaved" on the save bar. */
export const unsavedCountWords = (n: number): string => `${n.toLocaleString('en-GB')} unsaved`;

/** The audience each wall tile opens. Discord's is Connections › Discord, linked in its own words. */
export const AUDIENCE_PAGE: Readonly<Record<Audience, ConsolePageId>> = Object.freeze({
    page: 'public.page', clients: 'public.legal', members: 'public.sounds', discord: 'connections.discord', preview: 'public.preview',
});

// ── The save ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A link row the admin left empty (no label, no address) is no link: it is not sent. */
const blankLink = (l: BrandLink): boolean => l.label.trim() === '' && l.url.trim() === '';

/** The more links as they are sent, in the admin's order: trimmed, an empty icon left off, the empty rows left out. */
export const linksToSend = (links: readonly BrandLink[]): BrandLink[] =>
    links.filter((l) => !blankLink(l)).map((l) => {
        const icon = (l.icon ?? '').trim();
        return icon ? { id: l.id, label: l.label.trim(), url: l.url.trim(), icon } : { id: l.id, label: l.label.trim(), url: l.url.trim() };
    });

/** `admin:update_branding_identity`'s patch: ONLY the changed keys (a key absent is unchanged on the server). */
export function identityPatch(d: IdentityDraft, changed: ReadonlySet<IdentityKey>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const k of IDENTITY_KEYS) {
        if (!changed.has(k)) continue;
        if (k === 'founded') out.founded = d.founded.trim() === '' ? null : Number(d.founded.trim());
        else if (k === 'links') out.links = linksToSend(d.links);
        else if (k === 'tags' || k === 'recruiting' || k === 'blurb') out[k] = d[k];
        else out[k] = d[k].trim();
    }
    return out;
}

const foundedOk = (typed: string): boolean => {
    const t = typed.trim();
    if (t === '') return true;
    const n = Number(t);
    return /^\d+$/.test(t) && Number.isInteger(n) && n >= IDENTITY_BOUNDS.foundedMin && n <= IDENTITY_BOUNDS.foundedMax;
};

/**
 * What the server would refuse among the CHANGED fields, in its own words (BRAND_WORDS). An untouched stored value is never
 * judged: a name the move left longer than 60, a list of more links over 7, a legacy link, each is kept while unchanged.
 */
export function identityProblems(d: IdentityDraft, changed: ReadonlySet<IdentityKey>): Partial<Record<IdentityKey, string>> {
    const out: Partial<Record<IdentityKey, string>> = {};
    const name = d.name.trim();
    if (changed.has('name')) {
        if (!name) out.name = BRAND_WORDS.nameRequired;
        else if (name.length > IDENTITY_BOUNDS.nameMax) out.name = BRAND_WORDS.nameLong;
    }
    if (changed.has('iconUrl') && d.iconUrl.trim() !== '' && sanitizeImageUrlOrLocalPath(d.iconUrl.trim()) === null) out.iconUrl = BRAND_WORDS.logo;
    if (changed.has('heroImageUrl') && d.heroImageUrl.trim() !== '' && sanitizeImageUrl(d.heroImageUrl.trim()) === null) out.heroImageUrl = BRAND_WORDS.banner;
    if (changed.has('founded') && !foundedOk(d.founded)) out.founded = BRAND_WORDS.founded;
    if (changed.has('blurb')) {
        if (aboutPlainOf(d.blurb).length > IDENTITY_BOUNDS.aboutMax) out.blurb = BRAND_WORDS.aboutLong;
        else if (d.blurb.length > ABOUT_DOC_MAX) out.blurb = BRAND_WORDS.aboutHeavy;
    }
    if (changed.has('tags') && d.tags.length > IDENTITY_BOUNDS.tagsMax) out.tags = BRAND_WORDS.tagsMany;
    if (changed.has('discordUrl') && d.discordUrl.trim() !== '' && discordLinkOf(d.discordUrl.trim()) === null) out.discordUrl = BRAND_WORDS.discord;
    if (changed.has('rsiUrl') && d.rsiUrl.trim() !== '' && rsiLinkOf(d.rsiUrl.trim()) === null) out.rsiUrl = BRAND_WORDS.rsi;
    if (changed.has('websiteUrl') && d.websiteUrl.trim() !== '' && websiteLinkOf(d.websiteUrl.trim()) === null) out.websiteUrl = BRAND_WORDS.website;
    if (changed.has('links')) {
        const sent = linksToSend(d.links);
        if (sent.length > IDENTITY_BOUNDS.moreLinksMax) out.links = BRAND_WORDS.linksMany;
        else if (sent.some((l) => !l.label || l.label.length > IDENTITY_BOUNDS.linkLabelMax || sanitizePublicLinkUrl(l.url) === null)) out.links = BRAND_WORDS.link;
    }
    return out;
}

/** Why a typed tag cannot be added, in the server's words, or null. */
export function tagRefusal(typed: string): string | null {
    if (TAG_REFUSED_RE.test(typed) || TAG_CONTROL_RE.test(typed)) return BRAND_WORDS.tagRefused;
    if (typed.replace(/\s+/g, ' ').trim().length > IDENTITY_BOUNDS.tagLengthMax) return BRAND_WORDS.tagLong;
    return null;
}

/** The tags with one more (cleaned, one per spelling whatever the case); the same list when it adds nothing. */
export function withTag(tags: readonly string[], typed: string): string[] {
    const tag = cleanTag(typed);
    if (!tag || tags.length >= IDENTITY_BOUNDS.tagsMax) return [...tags];
    if (tags.some((t) => t.toUpperCase() === tag.toUpperCase())) return [...tags];
    return [...tags, tag];
}

/** How many links the page's Elsewhere holds: the three named ones set, then the more links. */
export const linkCount = (d: IdentityDraft): number =>
    [d.discordUrl, d.rsiUrl, d.websiteUrl].filter((u) => u.trim() !== '').length + linksToSend(d.links).length;

export const newMoreLink = (): BrandLink => ({ id: `lnk_${Math.random().toString(36).slice(2, 10)}`, label: '', url: '' });

// ── The `branding_face` read ──────────────────────────────────────────────────────────────────────────────────────────

export const BRANDING_FACE_SUBSET = 'branding_face';
export const BRANDING_PERMISSION = 'admin:config:branding';
export const THEME_PERMISSION = 'admin:config:theme';

export interface MoveRowRead {
    field: UndoableField;
    kind: MoveKind;
    old: MoveValue;
    audiences: Audience[];
    canUndo: boolean;
    undone: boolean;
}

export interface BrandingFaceRead {
    listing: { alliancesOn: boolean; cardListed: boolean; acceptsApproaches: boolean };
    memberCount: number | null;
    copyBehind: boolean;
    move: null | { state: 'moving' | 'moved'; movedAt: string | null; rows: MoveRowRead[]; cleanedTags: CleanedTag[] };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const KINDS: readonly string[] = ['replaced', 'added', 'carried'];
const isAudience = (v: unknown): v is Audience => typeof v === 'string' && (AUDIENCES as readonly string[]).includes(v);
const isMoveValue = (v: unknown): v is MoveValue => v === null || typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'));

function landRow(v: unknown): MoveRowRead | null {
    if (!isObj(v) || !isUndoableField(v.field) || typeof v.kind !== 'string' || !KINDS.includes(v.kind) || !isMoveValue(v.old)
        || !Array.isArray(v.audiences) || !v.audiences.every(isAudience) || typeof v.canUndo !== 'boolean' || typeof v.undone !== 'boolean') return null;
    return { field: v.field, kind: v.kind as MoveKind, old: v.old, audiences: v.audiences, canUndo: v.canUndo, undone: v.undone };
}

/** The read's answer, or null (Couldn't read this): a part it did not give is never drawn as a false or a 0. */
export function landBrandingFace(raw: unknown): BrandingFaceRead | null {
    if (!isObj(raw) || !isObj(raw.listing) || typeof raw.copyBehind !== 'boolean') return null;
    const l = raw.listing;
    if (typeof l.alliancesOn !== 'boolean' || typeof l.cardListed !== 'boolean' || typeof l.acceptsApproaches !== 'boolean') return null;
    const memberCount = typeof raw.memberCount === 'number' && Number.isSafeInteger(raw.memberCount) && raw.memberCount >= 0 ? raw.memberCount : null;
    let move: BrandingFaceRead['move'] = null;
    if (raw.move !== null && raw.move !== undefined) {
        const m = raw.move;
        if (!isObj(m) || (m.state !== 'moving' && m.state !== 'moved') || !Array.isArray(m.rows)) return null;
        const rows = m.rows.map(landRow);
        if (rows.some((r) => r === null)) return null;
        const cleanedTags = Array.isArray(m.cleanedTags)
            ? m.cleanedTags.filter((c): c is CleanedTag => isObj(c) && typeof c.from === 'string' && (c.to === null || typeof c.to === 'string'))
            : [];
        move = { state: m.state, movedAt: typeof m.movedAt === 'string' ? m.movedAt : null, rows: rows as MoveRowRead[], cleanedTags };
    }
    return { listing: { alliancesOn: l.alliancesOn, cardListed: l.cardListed, acceptsApproaches: l.acceptsApproaches }, memberCount, copyBehind: raw.copyBehind, move };
}

// ── The move notice (spec 6.8: Branding wins) ─────────────────────────────────────────────────────────────────────────

export const MOVE_WORDS = Object.freeze({
    title: 'Our face moved here',
    lead: (n: number): string => `Partner orgs now read this one identity. ${n.toLocaleString('en-GB')} ${n === 1 ? 'thing' : 'things'} changed for someone.`,
    footer: 'Anything not listed was the same in both places.',
    done: 'Done',
    confirmTitle: 'Close this?',
    confirmBody: 'The old values can no longer be put back, and the old pictures are removed.',
    confirmYes: 'Close it',
    putBack: 'Put back.',
    useOld: 'Use the old one',
    useOldOnes: 'Use the old ones',
    usePlain: 'Use the plain one',
    oldLogo: 'The old logo',
    oldBanner: 'The old banner',
    cleanedTags: 'Some tags were cleaned.',
});

/** What the notice counts: one per row, and the cleaned tags as one more when no tags row names them. */
export function moveChangeCount(move: { rows: readonly MoveRowRead[]; cleanedTags: readonly CleanedTag[] }): number {
    return move.rows.length + (cleanedTagsAlone(move) ? 1 : 0);
}

/** The cleaned tags drawn in a block of their own: cleaned, and no tags row to hold them. */
export const cleanedTagsAlone = (move: { rows: readonly MoveRowRead[]; cleanedTags: readonly CleanedTag[] }): boolean =>
    move.cleanedTags.length > 0 && !move.rows.some((r) => r.field === 'tags');

// ── A save that began and could not finish ─────────────────────────────────────────────────────────────────────────────

/**
 * The codes a write answers when part of it landed (lib/errors.ts WroteThenFailed): BRANDING_COPY_BEHIND, Branding saved and
 * only other orgs' copy is behind; BRANDING_PART_SAVED, the page saved and the name and logo did not; WROTE_THEN_FAILED, any
 * other. Never "nothing saved".
 */
export type PartSavedCode = 'BRANDING_COPY_BEHIND' | 'BRANDING_PART_SAVED' | 'WROTE_THEN_FAILED';
const PART_SAVED_CODES: readonly string[] = ['BRANDING_COPY_BEHIND', 'BRANDING_PART_SAVED', 'WROTE_THEN_FAILED'];

/** The part-saved code an error carries (apiService keeps the server's `code`), or null. */
export function partSavedCodeOf(e: unknown): PartSavedCode | null {
    const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
    return typeof code === 'string' && PART_SAVED_CODES.includes(code) ? code as PartSavedCode : null;
}

export const SAVE_UNFINISHED_TITLE = 'The save did not finish.';

/** A logo row from the page's plate (the org had no card: only visitors of the page saw it). */
export const isPlateRow = (row: MoveRowRead): boolean => row.field === 'logo';

const quoted = (v: MoveValue): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.join(', ') : '');

/** One row's words: what changed, the button (only where it may be put back), and the note on a row that cannot be. */
export function moveRowWords(row: MoveRowRead): { words: string; button: string | null; note: string | null } {
    const replaced = row.kind === 'replaced';
    const button = row.canUndo ? (row.field === 'tags' ? MOVE_WORDS.useOldOnes : row.field === 'about' && sameAboutRow(row) ? MOVE_WORDS.usePlain : MOVE_WORDS.useOld) : null;
    let words: string;
    switch (row.field) {
        case 'name':
            words = replaced ? `Partner orgs saw “${quoted(row.old)}”. They now see your name.` : 'Partner orgs now see your name.';
            break;
        case 'logo':
            if (isPlateRow(row)) words = 'Visitors saw a different picture on your page’s plate. Using it here makes it your logo everywhere.';
            else words = replaced ? 'Partner orgs saw a different logo.' : row.kind === 'added' ? 'Partner orgs now see your logo.' : 'Your logo came from Our face.';
            break;
        case 'banner':
            words = replaced ? 'Visitors and partner orgs saw a different banner. Using it here puts it on your members’ home band too.'
                : row.kind === 'added' ? 'Partner orgs now see your banner.' : 'Your banner came from Our face.';
            break;
        case 'about':
            if (sameAboutRow(row)) words = 'Your public page shows your formatted About again.';
            else words = replaced ? 'Partner orgs and your page showed the About from Our face.' : row.kind === 'added' ? 'Partner orgs now see your About.' : 'Your About came from Our face.';
            break;
        case 'tags':
            words = replaced ? 'The card’s areas are now your tags.' : row.kind === 'added' ? 'Partner orgs now see your tags.' : 'Your tags came from Our face.';
            break;
        case 'discord':
            words = replaced ? 'Partner orgs saw a different Discord invite.' : row.kind === 'added' ? 'Partner orgs now see your Discord invite.' : 'Your Discord invite came from Our face.';
            break;
        case 'rsi':
            words = replaced ? 'Partner orgs saw a different RSI page. Partners’ code follows it.' : row.kind === 'added' ? 'Partner orgs now see your RSI page.' : 'Your RSI page came from Our face.';
            break;
    }
    let note: string | null = null;
    if (replaced && !row.canUndo && !row.undone && (row.field === 'discord' || row.field === 'rsi')) {
        note = `The old one is not ${row.field === 'discord' ? 'a Discord invite' : 'an RSI org page'}, so it cannot be put back here. Add it under the more links if you still want it.`;
    }
    return { words, button: row.undone ? null : button, note };
}

/** The About row whose words were the same in both places: only the page's formatting moved (its one audience is the page). */
function sameAboutRow(row: MoveRowRead): boolean {
    return row.field === 'about' && row.audiences.length === 1 && row.audiences[0] === 'page';
}

/** A cleaned tag, in words. */
export const cleanedTagWords = (c: CleanedTag): string => (c.to === null ? `“${c.from}” was removed` : `“${c.from}” became “${c.to}”`);

/** "Tue 08 Dec", the move's date in the viewer's own clock. */
export function moveDateWords(iso: string | null): string | null {
    if (!iso) return null;
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return null;
    return new Date(t).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' }).replace(',', '');
}
