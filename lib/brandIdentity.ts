// =============================================================================
// Branding, one home: the org's identity, set once on Admin console › Branding › Identity
// =============================================================================
// The name and logo live in `brandingConfig`, the rest of the face in `publicPageConfig`. Every reader draws from there: the
// public page, other orgs (through the server-written copy on `org_directory_profiles`), clients, members, Discord and a
// shared link's preview. This module is the one judgement of what the identity is, what other orgs' copy holds, where each
// field shows, what a shared link falls back to, and what the move from Our face decided (planBrandMove).
//
// Pure and browser-safe: it imports only pure lib modules, never lib/db, api or a server-only package. The browser, the
// server and the uplift step (lib/db/uplift/steps/brandingOneHome.ts) all read it (tests/clientProgramBoundary.test.ts and
// the uplift import-closure test hold it so).

import {
    FACE_DESCRIPTION_MAX, FACE_FOCUS_LENGTH_MAX, FACE_FOCUS_MAX, FACE_NAME_MAX, isFaceRecruitment,
} from './allianceFace.js';
import { sanitizeImageUrl, sanitizeImageUrlOrLocalPath } from './imageUrl.js';
import { sanitizePublicLinkUrl } from './linkUrl.js';
import { cleanDisplayName } from './displayName.js';
import { tryParseTiptapJson } from './tiptapValidate.js';
import { stripHtml } from './textSanitize.js';
import { orgCodeOf, rsiOrgIdOf } from './alliances.js';

// ── The bounds (the spec's table 1.1) ─────────────────────────────────────────────────────────────────────────────────

/** The serialised About document's ceiling: the plain text is held to 4,000, the formatting around it to this. */
export const ABOUT_DOC_MAX = 24_000;

export const IDENTITY_BOUNDS = Object.freeze({
    /** A name typed on Identity. A stored longer name is kept while unchanged. */
    nameMax: 60,
    /** What Undo may put back (the profile's own bound). */
    nameUndoMax: FACE_NAME_MAX,
    mottoMax: 120,
    foundedMin: 2900,
    foundedMax: 3100,
    /** The About's plain text. */
    aboutMax: FACE_DESCRIPTION_MAX,
    aboutDocMax: ABOUT_DOC_MAX,
    tagsMax: FACE_FOCUS_MAX,
    tagLengthMax: FACE_FOCUS_LENGTH_MAX,
    /** The links after the three named ones. */
    moreLinksMax: 7,
    linkLabelMax: 40,
    /** The page's Elsewhere list in all. */
    pageLinksMax: 10,
});

/** The words a refused identity field answers with (400): plain words, never an identifier. */
export const BRAND_WORDS = Object.freeze({
    nameRequired: 'The org needs a name.',
    nameLong: `The name is longer than ${IDENTITY_BOUNDS.nameMax} characters. Shorten it and save again.`,
    logo: 'That logo is not a picture this page can show. Upload it again.',
    banner: 'That banner is not a picture this page can show. Upload it again.',
    founded: `Founded is a year between ${IDENTITY_BOUNDS.foundedMin} and ${IDENTITY_BOUNDS.foundedMax}.`,
    aboutLong: 'About is longer than 4,000 characters. Shorten it and save again.',
    aboutHeavy: 'About has too much formatting to save. Remove some and save again.',
    tagRefused: 'A tag may not hold commas, braces, quotes or backslashes.',
    tagLong: `A tag is at most ${FACE_FOCUS_LENGTH_MAX} characters.`,
    tagsMany: `Up to ${FACE_FOCUS_MAX} tags.`,
    recruiting: 'Recruiting is Open, Invite only or Closed.',
    rsi: 'That is not an RSI org page address.',
    discord: 'That is not a Discord invite.',
    website: 'The website must be a public https address.',
    linksMany: `Up to ${IDENTITY_BOUNDS.moreLinksMax} more links. Remove some and save again.`,
    link: 'Each link needs a label and a public https address.',
});

/** The seeded logo: a cleared logo returns to it (the save), and Identity offers Remove only for another one. */
export const DEFAULT_BRAND_ICON = '/media/cross-swords.png';

/** The words while the move from Our face has not reached this org (2.1 step 1, 1.2). */
export const BRAND_MOVING_WORDS = 'Branding is moving to its new home. Try again in a few minutes.';

// ── The identity ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Recruiting as stored; null is not said (no chip anywhere, never "Not recruiting"). Selective reads "Invite only". */
export type BrandRecruiting = 'Open' | 'Selective' | 'Closed';

/** One of the page's more links, as stored. */
export interface BrandLink {
    id: string;
    label: string;
    url: string;
    icon?: string;
}

export interface BrandIdentity {
    name: string;
    iconUrl: string;
    heroImageUrl: string;
    motto: string;
    founded: number | null;
    tags: string[];
    /** The About as stored: a Tiptap document as a string, or legacy plain text. */
    about: string;
    recruiting: BrandRecruiting | null;
    discordUrl: string;
    rsiUrl: string;
    websiteUrl: string;
    links: BrandLink[];
}

type Bag = Record<string, unknown>;
const bagOf = (v: unknown): Bag => (v && typeof v === 'object' && !Array.isArray(v) ? v as Bag : {});
const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The stored more links, read defensively (a link with no label or address is no link). */
export function storedLinksOf(raw: unknown): BrandLink[] {
    if (!Array.isArray(raw)) return [];
    const out: BrandLink[] = [];
    raw.forEach((item, i) => {
        const l = bagOf(item);
        if (typeof l.label !== 'string' || typeof l.url !== 'string') return;
        const id = typeof l.id === 'string' && l.id ? l.id : `link-${i}`;
        out.push(typeof l.icon === 'string' && l.icon ? { id, label: l.label, url: l.url, icon: l.icon } : { id, label: l.label, url: l.url });
    });
    return out;
}

/** The identity from the two stored blobs; a wrong type reads as empty. */
export function identityOf(brandingConfig: unknown, publicPageConfig: unknown): BrandIdentity {
    const b = bagOf(brandingConfig);
    const p = bagOf(publicPageConfig);
    const founded = typeof p.founded === 'number' && Number.isInteger(p.founded)
        && p.founded >= IDENTITY_BOUNDS.foundedMin && p.founded <= IDENTITY_BOUNDS.foundedMax ? p.founded : null;
    return {
        name: textOf(b.name),
        iconUrl: textOf(b.iconUrl),
        heroImageUrl: textOf(p.heroImageUrl),
        motto: textOf(p.motto),
        founded,
        tags: Array.isArray(p.tags) ? p.tags.filter((t): t is string => typeof t === 'string') : [],
        about: textOf(p.blurb),
        recruiting: isFaceRecruitment(p.recruiting) ? p.recruiting : null,
        discordUrl: textOf(p.discordUrl),
        rsiUrl: textOf(p.rsiUrl),
        websiteUrl: textOf(p.websiteUrl),
        links: storedLinksOf(p.links),
    };
}

// ── About, plain ───────────────────────────────────────────────────────────────────────────────────────────────────────

const TEXT_BLOCKS = new Set(['paragraph', 'heading', 'codeBlock']);
// eslint-disable-next-line no-control-regex
const PLAIN_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
/** A legacy About is read under this, well past any bound, before it is folded. */
const LEGACY_SCAN_MAX = 100_000;

function inlineTextOf(content: unknown): string {
    if (!Array.isArray(content)) return '';
    return content.map((n) => {
        const node = bagOf(n);
        if (node.type === 'text') return textOf(node.text);
        if (node.type === 'hardBreak') return '\n';
        return inlineTextOf(node.content);
    }).join('');
}

function blockTextsOf(node: unknown, out: string[]): void {
    const n = bagOf(node);
    if (typeof n.type === 'string' && TEXT_BLOCKS.has(n.type)) {
        out.push(inlineTextOf(n.content));
        return;
    }
    if (Array.isArray(n.content)) for (const child of n.content) blockTextsOf(child, out);
}

/**
 * The About as plain text: a Tiptap document gives each block's text, one block a line; anything else is legacy plain text
 * through stripHtml. Runs of spaces folded, each line trimmed, the whole trimmed. The server writes it beside the About
 * (`aboutPlain`); the cards, search, partners and a shared link's description read it; the screens compute it the same way.
 */
export function aboutPlainOf(about: unknown): string {
    if (typeof about !== 'string' || about.trim() === '') return '';
    const doc = tryParseTiptapJson(about);
    let text: string;
    if (doc) {
        const blocks: string[] = [];
        blockTextsOf(doc, blocks);
        text = blocks.join('\n');
    } else {
        text = stripHtml(about, LEGACY_SCAN_MAX);
    }
    return text.replace(/\r\n?/g, '\n').replace(PLAIN_CONTROL_RE, '')
        .split('\n').map((line) => line.replace(/[^\S\n]+/g, ' ').trim()).join('\n').trim();
}

/**
 * The plain words of the safe HTML the public page's projection carries (`blurbHtml`, tiptapJsonToSafeHtml's output): every
 * block and line break a space, the tags out, the walker's five escapes read back. For the shared link's description, which
 * reads the door's projection, never the page's blob (api/index.ts); the meta writer escapes it again.
 */
export function plainOfSafeHtml(html: unknown): string {
    if (typeof html !== 'string' || html.trim() === '') return '';
    const spaced = html.replace(/<br\s*\/?>|<\/(?:p|h[1-6]|li|blockquote)>/gi, ' ');
    return stripHtml(spaced, LEGACY_SCAN_MAX)
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
        .replace(PLAIN_CONTROL_RE, '').replace(/\s+/g, ' ').trim();
}

/** Words compared as the move compares them: every run of whitespace one space. */
export const foldWords = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

/** A plain About as a Tiptap document of paragraphs, one a line (Undo of an About Our face held as plain text). */
export function aboutDocOfPlain(plain: string): string {
    const lines = plain.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim());
    const content = lines.map((line) => (line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' }));
    return JSON.stringify({ type: 'doc', content: content.length > 0 ? content : [{ type: 'paragraph' }] });
}

// ── Tags ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a tag may not hold: the focus-area rule (the Directory's and /orgs' array filter) and every control character. */
export const TAG_REFUSED_RE = /[,{}"\\]/;
// eslint-disable-next-line no-control-regex
export const TAG_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

/** One tag cleaned: the refused characters dropped, controls as spaces, spaces folded, trimmed, cut at 40; empty is null. */
export function cleanTag(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const cleaned = raw.replace(/[,{}"\\]/g, '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, ' ')
        .replace(/\s+/g, ' ').trim().slice(0, FACE_FOCUS_LENGTH_MAX).trim();
    return cleaned || null;
}

export interface CleanedTag { from: string; to: string | null }

/**
 * Tags cleaned: each through cleanTag, empties and case-folded duplicates dropped, the first twelve kept. `cleaned` names each
 * tag the cleaning changed or removed (its spaces aside), for the move's notice.
 */
export function cleanTags(list: unknown): { tags: string[]; cleaned: CleanedTag[] } {
    const tags: string[] = [];
    const cleaned: CleanedTag[] = [];
    const seen = new Set<string>();
    for (const raw of Array.isArray(list) ? list : []) {
        if (typeof raw !== 'string') continue;
        const plain = raw.replace(/\s+/g, ' ').trim();
        const to = cleanTag(raw);
        if (!to) {
            if (plain) cleaned.push({ from: plain, to: null });
            continue;
        }
        const key = to.toLowerCase();
        if (seen.has(key) || tags.length >= FACE_FOCUS_MAX) {
            cleaned.push({ from: plain, to: null });
            continue;
        }
        seen.add(key);
        tags.push(to);
        if (to !== plain) cleaned.push({ from: plain, to });
    }
    return { tags, cleaned };
}

/** Two tag lists the same, in order, case folded. */
export const sameTags = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && a.every((t, i) => t.toLowerCase() === b[i].toLowerCase());

// ── Links ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** 035's RSI rule (case-insensitive); the address must also name an RSI org (rsiOrgIdOf). */
export const RSI_LINK_RE = /^https?:\/\/([a-z0-9-]+\.)*robertsspaceindustries\.com([/?#:]|$)/i;
/** 035's Discord rule (case-insensitive). `discord://` is refused: it is no web link. */
export const DISCORD_LINK_RE = /^https?:\/\/([a-z0-9-]+\.)*(discord\.gg|discord\.com|discordapp\.com)([/?#:]|$)/i;

/** An RSI org page address, sanitised, or null when it is not one. */
export function rsiLinkOf(raw: unknown): string | null {
    const url = sanitizePublicLinkUrl(raw);
    return url && RSI_LINK_RE.test(url) && rsiOrgIdOf(url) !== null ? url : null;
}

/** A Discord invite, sanitised, or null when it is not one. */
export function discordLinkOf(raw: unknown): string | null {
    const url = sanitizePublicLinkUrl(raw);
    return url && DISCORD_LINK_RE.test(url) ? url : null;
}

/** A website: a public https address, sanitised, or null. */
export function websiteLinkOf(raw: unknown): string | null {
    const url = sanitizePublicLinkUrl(raw);
    return url && url.startsWith('https:') ? url : null;
}

/** The named links' fixed words and icons on the page's Elsewhere list. */
export const NAMED_LINKS = Object.freeze({
    discord: { label: 'Discord', icon: 'fa-brands fa-discord' },
    rsi: { label: 'RSI org page', icon: 'fa-solid fa-globe' },
    website: { label: 'Website', icon: 'fa-solid fa-link' },
});

/** The public page's Elsewhere list: Discord, the RSI org page and the website first, then the more links; at most 10. */
export function pageLinksOf(identity: Pick<BrandIdentity, 'discordUrl' | 'rsiUrl' | 'websiteUrl' | 'links'>): BrandLink[] {
    const out: BrandLink[] = [];
    if (identity.discordUrl) out.push({ id: 'brand-discord', label: NAMED_LINKS.discord.label, url: identity.discordUrl, icon: NAMED_LINKS.discord.icon });
    if (identity.rsiUrl) out.push({ id: 'brand-rsi', label: NAMED_LINKS.rsi.label, url: identity.rsiUrl, icon: NAMED_LINKS.rsi.icon });
    if (identity.websiteUrl) out.push({ id: 'brand-website', label: NAMED_LINKS.website.label, url: identity.websiteUrl, icon: NAMED_LINKS.website.icon });
    for (const l of identity.links) out.push(l.icon ? { id: l.id, label: l.label, url: l.url, icon: l.icon } : { id: l.id, label: l.label, url: l.url });
    return out.slice(0, IDENTITY_BOUNDS.pageLinksMax);
}

// ── Other orgs' copy (org_directory_profiles) ──────────────────────────────────────────────────────────────────────────

/** The identity columns of `org_directory_profiles`, as the server writes them. Never the two switches or the typed count. */
export interface DirectoryCopy {
    display_name: string;
    description: string | null;
    logo_url: string | null;
    banner_url: string | null;
    focus_areas: string[];
    recruitment_status: BrandRecruiting | null;
    discord_invite_url: string | null;
    rsi_org_url: string | null;
}

export const DIRECTORY_COPY_COLUMNS: readonly (keyof DirectoryCopy)[] = Object.freeze([
    'display_name', 'description', 'logo_url', 'banner_url', 'focus_areas', 'recruitment_status', 'discord_invite_url', 'rsi_org_url',
]);

/**
 * The copy other orgs read, from the identity as stored. A local logo (the seeded default) is no address another org can
 * draw: null, and the card draws initials. A stored tag that breaks the focus-area rule never reaches the filters. The copy
 * carries the face whether the page is published or not.
 */
export function directoryCopyOf(identity: BrandIdentity): DirectoryCopy {
    const plain = aboutPlainOf(identity.about).slice(0, FACE_DESCRIPTION_MAX);
    return {
        display_name: cleanDisplayName(identity.name, FACE_NAME_MAX),
        description: plain || null,
        logo_url: sanitizeImageUrl(identity.iconUrl),
        banner_url: sanitizeImageUrl(identity.heroImageUrl),
        focus_areas: cleanTags(identity.tags).tags,
        recruitment_status: identity.recruiting,
        discord_invite_url: discordLinkOf(identity.discordUrl),
        rsi_org_url: rsiLinkOf(identity.rsiUrl),
    };
}

/** The copy columns a stored row differs on (focus areas in order, case kept: the copy is what is written). */
export function copyDifferences(stored: Partial<Record<keyof DirectoryCopy, unknown>> | null, copy: DirectoryCopy): Array<keyof DirectoryCopy> {
    const out: Array<keyof DirectoryCopy> = [];
    for (const col of DIRECTORY_COPY_COLUMNS) {
        const want = copy[col];
        const have = stored ? stored[col] ?? null : undefined;
        if (Array.isArray(want)) {
            const list = Array.isArray(have) ? have : [];
            if (list.length !== want.length || want.some((t, i) => list[i] !== t)) out.push(col);
        } else if (have !== want) {
            out.push(col);
        }
    }
    return out;
}

// ── Where each field shows ─────────────────────────────────────────────────────────────────────────────────────────────

export type Audience = 'page' | 'clients' | 'members' | 'discord' | 'preview';
export const AUDIENCES: readonly Audience[] = Object.freeze(['page', 'clients', 'members', 'discord', 'preview']);
export const AUDIENCE_WORDS: Readonly<Record<Audience, string>> = Object.freeze({
    page: 'Public page',
    clients: 'Clients',
    members: 'Members',
    discord: 'Discord',
    preview: 'Link preview',
});

export type BrandField =
    | 'name' | 'logo' | 'banner' | 'tagline' | 'founded' | 'tags' | 'recruiting' | 'about'
    | 'discord' | 'rsi' | 'website' | 'links' | 'colour' | 'ground';

const ALL: readonly Audience[] = AUDIENCES;
/** The fixed map of field to the audiences that draw it (section 3's readers). */
export const FIELD_AUDIENCES: Readonly<Record<BrandField, readonly Audience[]>> = Object.freeze({
    name: ALL,
    logo: ALL,
    // Clients: the client's pages draw the banner and the tagline whether or not the page is on
    // (components/views/client/OrgFace.tsx, ClientFooter.tsx; the org_face read). Never the About: the public page's alone, a
    // client has read it before signing in.
    banner: Object.freeze(['page', 'clients', 'members', 'preview'] as Audience[]),
    tagline: Object.freeze(['page', 'clients', 'members', 'preview'] as Audience[]),
    founded: Object.freeze(['page'] as Audience[]),
    tags: Object.freeze(['page'] as Audience[]),
    recruiting: Object.freeze(['page'] as Audience[]),
    about: Object.freeze(['page', 'preview'] as Audience[]),
    discord: Object.freeze(['page', 'clients'] as Audience[]),
    rsi: Object.freeze(['page'] as Audience[]),
    website: Object.freeze(['page'] as Audience[]),
    links: Object.freeze(['page'] as Audience[]),
    colour: Object.freeze(['page', 'clients', 'members', 'preview'] as Audience[]),
    ground: Object.freeze(['page'] as Audience[]),
});

// ── A shared link's preview ────────────────────────────────────────────────────────────────────────────────────────────

export const SHARE_DESCRIPTION_DEFAULT = 'Secure Operations Terminal';
const SHARE_ABOUT_MAX = 160;

/**
 * The ONE fallback chain for a shared link (api/index.ts and the Link preview tile and tab): the Open Graph fields when set,
 * else the name; the start of the About and the banner only while the page is published; then the tagline and the platform's
 * picture.
 */
export function sharePreviewOf(input: {
    og: unknown;
    identity: { name: string; motto: string; heroImageUrl: string; aboutPlain?: string; about?: string };
    published: boolean;
    platformImage: string;
}): { title: string; description: string; image: string } {
    const og = bagOf(input.og);
    const { identity, published } = input;
    const plain = identity.aboutPlain !== undefined ? identity.aboutPlain : aboutPlainOf(identity.about ?? '');
    const about = published ? foldWords(plain).slice(0, SHARE_ABOUT_MAX).trim() : '';
    const banner = published ? sanitizeImageUrl(identity.heroImageUrl) ?? '' : '';
    return {
        title: textOf(og.title) || identity.name,
        description: textOf(og.description) || about || identity.motto || SHARE_DESCRIPTION_DEFAULT,
        image: textOf(og.imageUrl) || banner || input.platformImage,
    };
}

/** The invite clients see: Clients' different invite when one is set, else the one on Identity. */
export function clientInviteOf(heroCardConfig: unknown, publicPageConfig: unknown): string {
    return textOf(bagOf(heroCardConfig).discordUrl) || textOf(bagOf(publicPageConfig).discordUrl) || '';
}

/**
 * Our code as the screens say it: the RSI id the link names, and the address code partners see instead when another org on
 * MyRSI names the same page. Never the shared-RSI probe (facesOf): run for our own org it would tell an admin whether some
 * other org, listed or not, names a given RSI page.
 */
export function partnerCodeOf(slug: string, rsiUrl: string | null | undefined): { rsi: string | null; fallback: string } {
    return { rsi: rsiOrgIdOf(rsiUrl ?? null), fallback: orgCodeOf({ slug, rsiOrgUrl: null }, new Set()) };
}

// ── The move from Our face (the uplift step console.branding_one_home) ───────────────────────────────────────────────

export type UndoableField = 'name' | 'logo' | 'banner' | 'about' | 'tags' | 'discord' | 'rsi';
export const UNDOABLE_FIELDS: readonly UndoableField[] = Object.freeze(['name', 'logo', 'banner', 'about', 'tags', 'discord', 'rsi']);
export const isUndoableField = (v: unknown): v is UndoableField => typeof v === 'string' && (UNDOABLE_FIELDS as readonly string[]).includes(v);

export type MoveKind = 'replaced' | 'added' | 'carried';
export type MoveValue = string | string[] | null;

export interface BrandMoveRow {
    field: UndoableField;
    kind: MoveKind;
    /** The value before the move (the profile's, or the page's plate). */
    old: MoveValue;
    /** The Branding value the move kept, as the move compared it. */
    kept: MoveValue;
    audiences: Audience[];
    undoable: boolean;
    undoneAt: string | null;
}

export interface LiftedLink { field: 'discord' | 'rsi'; label: string; url: string; icon?: string }

export interface BrandMoveTarget {
    tags: string[];
    recruiting: BrandRecruiting | null;
    discordUrl: string;
    rsiUrl: string;
    links: BrandLink[];
    aboutPlain: string;
    clearClientInvite: boolean;
    lifted: LiftedLink[];
}

export interface BrandMoveRecord {
    version: 1;
    rev: number;
    state: 'moving' | 'moved';
    startedAt: string | null;
    movedAt: string | null;
    dismissedAt: string | null;
    hadRow: boolean;
    rows: BrandMoveRow[];
    cleanedTags: CleanedTag[];
    target: BrandMoveTarget | null;
}

/** The record an org with no profile row gets on first use: moved, nothing to record, closed. */
export function movedWithNothingRecord(now: string): BrandMoveRecord {
    return { version: 1, rev: 1, state: 'moved', startedAt: now, movedAt: now, dismissedAt: now, hadRow: false, rows: [], cleanedTags: [], target: null };
}

/** The record as stored, read defensively; null when there is none or it is not one. */
export function moveRecordOf(raw: unknown): BrandMoveRecord | null {
    const r = bagOf(raw);
    if (r.state !== 'moving' && r.state !== 'moved') return null;
    const rows: BrandMoveRow[] = Array.isArray(r.rows) ? r.rows.flatMap((x) => {
        const row = bagOf(x);
        if (!isUndoableField(row.field)) return [];
        const kind = row.kind === 'replaced' || row.kind === 'added' || row.kind === 'carried' ? row.kind : null;
        if (!kind) return [];
        const value = (v: unknown): MoveValue => (typeof v === 'string' ? v
            : Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : null);
        return [{
            field: row.field, kind, old: value(row.old), kept: value(row.kept),
            audiences: Array.isArray(row.audiences) ? row.audiences.filter((a): a is Audience => (AUDIENCES as readonly unknown[]).includes(a)) : [],
            undoable: row.undoable === true,
            undoneAt: typeof row.undoneAt === 'string' ? row.undoneAt : null,
        }];
    }) : [];
    const cleanedTags: CleanedTag[] = Array.isArray(r.cleanedTags) ? r.cleanedTags.flatMap((x) => {
        const c = bagOf(x);
        return typeof c.from === 'string' ? [{ from: c.from, to: typeof c.to === 'string' ? c.to : null }] : [];
    }) : [];
    const t = bagOf(r.target);
    const target: BrandMoveTarget | null = r.target && typeof r.target === 'object' ? {
        tags: Array.isArray(t.tags) ? t.tags.filter((x): x is string => typeof x === 'string') : [],
        recruiting: isFaceRecruitment(t.recruiting) ? t.recruiting : null,
        discordUrl: textOf(t.discordUrl),
        rsiUrl: textOf(t.rsiUrl),
        links: storedLinksOf(t.links),
        aboutPlain: textOf(t.aboutPlain),
        clearClientInvite: t.clearClientInvite === true,
        lifted: Array.isArray(t.lifted) ? t.lifted.flatMap((x) => {
            const l = bagOf(x);
            if ((l.field !== 'discord' && l.field !== 'rsi') || typeof l.url !== 'string') return [];
            return [{ field: l.field, label: textOf(l.label), url: l.url, ...(typeof l.icon === 'string' && l.icon ? { icon: l.icon } : {}) }];
        }) : [],
    } : null;
    const rev = typeof r.rev === 'number' && Number.isSafeInteger(r.rev) ? r.rev : 0;
    return {
        version: 1, rev, state: r.state,
        startedAt: typeof r.startedAt === 'string' ? r.startedAt : null,
        movedAt: typeof r.movedAt === 'string' ? r.movedAt : null,
        dismissedAt: typeof r.dismissedAt === 'string' ? r.dismissedAt : null,
        hadRow: r.hadRow === true,
        rows, cleanedTags, target,
    };
}

/**
 * For the media clean-up (lib/orgMediaGc.ts): every picture the move's record still holds as an old value while its notice is
 * open, so Undo can put it back; none once Done closed it, and then the old pictures are reclaimed after the grace.
 */
export function moveImagesOf(raw: unknown): string[] {
    const record = moveRecordOf(raw);
    if (!record || record.dismissedAt) return [];
    return record.rows.flatMap((r) => ((r.field === 'logo' || r.field === 'banner') && typeof r.old === 'string' && r.old ? [r.old] : []));
}

/** The profile row the move compares against (org_directory_profiles' identity columns), or none. */
export interface MoveProfile {
    display_name: string | null;
    description: string | null;
    logo_url: string | null;
    banner_url: string | null;
    focus_areas: string[] | null;
    recruitment_status: string | null;
    discord_invite_url: string | null;
    rsi_org_url: string | null;
}

export interface BrandMoveInput {
    brandingConfig: unknown;
    publicPageConfig: unknown;
    heroCardConfig: unknown;
    profile: MoveProfile | null;
    /** The public page is published (`publicPageConfig.enabled`). */
    published: boolean;
}

export interface BrandMovePlan {
    hadRow: boolean;
    rows: BrandMoveRow[];
    cleanedTags: CleanedTag[];
    target: BrandMoveTarget;
    /** The copy as the move leaves it. */
    copy: DirectoryCopy;
}

const nonEmpty = (v: MoveValue): boolean => (Array.isArray(v) ? v.length > 0 : typeof v === 'string' && v.trim() !== '');

/** Whether Undo can write `old` through its bound (5.5). */
function passesUndoBound(field: UndoableField, old: MoveValue): boolean {
    if (!nonEmpty(old)) return false;
    switch (field) {
        case 'name': return cleanDisplayName(old, FACE_NAME_MAX) !== '';
        case 'logo': return sanitizeImageUrlOrLocalPath(old) !== null;
        case 'banner': return sanitizeImageUrl(old) !== null;
        case 'about': return typeof old === 'string' && aboutPlainOf(old).length <= IDENTITY_BOUNDS.aboutMax;
        case 'tags': return cleanTags(old).tags.length > 0;
        case 'discord': return discordLinkOf(old) !== null;
        case 'rsi': return rsiLinkOf(old) !== null;
    }
}

/**
 * The move's pure judgement for one org (5.3): Branding wins every compared field; where the profile said something else,
 * a row records the old value, the audiences that saw it change and whether Undo can put it back. A row nobody saw change is
 * not recorded. The target is what the page's blob gains (tags cleaned, recruiting and the named links, the plain About);
 * the copy is other orgs' card as the move leaves it.
 */
export function planBrandMove(input: BrandMoveInput): BrandMovePlan {
    const page = bagOf(input.publicPageConfig);
    const hero = bagOf(input.heroCardConfig);
    const before = identityOf(input.brandingConfig, page);
    const row = input.profile;
    const hadRow = row !== null;
    const published = input.published;
    const rows: BrandMoveRow[] = [];
    const record = (field: UndoableField, kind: MoveKind, old: MoveValue, kept: MoveValue, seen: Audience[]) => {
        const allowed = FIELD_AUDIENCES[field];
        const audiences = AUDIENCES.filter((a) => seen.includes(a) && allowed.includes(a));
        if (audiences.length === 0) return;
        rows.push({ field, kind, old, kept, audiences, undoable: kind === 'replaced' && passesUndoBound(field, old), undoneAt: null });
    };
    // Who read the profile before the move: other orgs wherever a row existed, and the published page (readPublicFace drew
    // the name, plate, banner, About and tags from the row).
    const pageSaw = published && hadRow;
    const profileSeen = (): Audience[] => [...(pageSaw ? ['page' as const] : [])];

    // Tags: Branding's, cleaned.
    const { tags, cleaned: cleanedTags } = cleanTags(before.tags);
    // Recruiting: carried from the profile (a valid word), else not said.
    const recruiting: BrandRecruiting | null = row && isFaceRecruitment(row.recruitment_status) ? row.recruitment_status : before.recruiting;

    // The client invite as stored: clients saw only this before the move (the one invite reaches them where it is empty).
    const heroInvite = textOf(hero.discordUrl);

    // The named links: the first page link matching each rule is lifted into its slot, kept whole in `lifted`.
    let links = [...before.links];
    const lifted: LiftedLink[] = [];
    const lift = (field: 'discord' | 'rsi', test: (u: string) => string | null): string => {
        const i = links.findIndex((l) => test(l.url) !== null);
        if (i < 0) return '';
        const l = links[i];
        links = links.filter((_, j) => j !== i);
        lifted.push({ field, label: l.label, url: l.url, ...(l.icon ? { icon: l.icon } : {}) });
        return test(l.url) as string;
    };
    const named = (field: 'discord' | 'rsi', test: (u: string) => string | null, profileValue: string | null, label: string): string => {
        const fromPage = lift(field, test);
        const old = profileValue && profileValue.trim() ? profileValue.trim() : null;
        if (!old) return fromPage;
        const fits = test(old);
        if (!fits) {
            // Our face took any public https link or a discord:// URI: never put in the named slot, carried into the more links.
            if (!links.some((l) => l.url === old) && fromPage !== old) {
                links.push({ id: `lnk_moved_${field}`, label, url: old, ...(field === 'discord' ? { icon: NAMED_LINKS.discord.icon } : {}) });
            }
            if (fromPage && fromPage !== old) record(field, 'replaced', old, fromPage, []);
            else record(field, 'carried', old, old, published ? ['page'] : []);
            return fromPage;
        }
        if (fromPage) {
            if (fromPage !== fits) record(field, 'replaced', old, fromPage, []);
            return fromPage;
        }
        // Only the profile said it: carried into the slot, now drawn on the page too, and an invite reaches clients where they
        // had none of their own (clientInviteOf): recorded whether or not the page is published, so the notice and the dry
        // run say it.
        record(field, 'carried', old, fits, [...(published ? ['page' as const] : []), ...(field === 'discord' && heroInvite === '' ? ['clients' as const] : [])]);
        return fits;
    };

    const discordUrl = named('discord', discordLinkOf, row?.discord_invite_url ?? null, NAMED_LINKS.discord.label);
    const rsiUrl = named('rsi', rsiLinkOf, row?.rsi_org_url ?? null, NAMED_LINKS.rsi.label);

    // The client invite: the same as the one invite, cleared (a later Identity change reaches clients); else kept.
    const clearClientInvite = heroInvite !== '' && heroInvite === discordUrl;
    // Clients now see the one invite where they had none.
    if (heroInvite === '' && discordUrl !== '') {
        const discordRow = rows.find((r) => r.field === 'discord');
        if (discordRow && !discordRow.audiences.includes('clients')) {
            discordRow.audiences = AUDIENCES.filter((a) => a === 'clients' || discordRow.audiences.includes(a));
        }
    }

    const aboutPlain = aboutPlainOf(before.about);
    const after: BrandIdentity = { ...before, tags, recruiting, discordUrl, rsiUrl, links };
    const copy = directoryCopyOf(after);

    if (row) {
        // Name.
        const oldName = (row.display_name ?? '').trim();
        if (oldName !== copy.display_name) record('name', 'replaced', oldName || null, copy.display_name, profileSeen());
        // Logo: the card's logo, and the published page's plate.
        const oldLogo = row.logo_url && row.logo_url.trim() ? row.logo_url : null;
        if (oldLogo !== copy.logo_url) {
            if (oldLogo) record('logo', 'replaced', oldLogo, copy.logo_url, profileSeen());
            else record('logo', 'added', null, copy.logo_url, []);
        }
        // Banner: Branding's, '' included.
        const oldBanner = row.banner_url && row.banner_url.trim() ? row.banner_url : null;
        const keptBanner = before.heroImageUrl;
        if ((oldBanner ?? '') !== keptBanner) {
            if (oldBanner) record('banner', 'replaced', oldBanner, keptBanner, profileSeen());
            else record('banner', 'added', null, keptBanner, profileSeen());
        }
        // About: the same words bring the formatting back to the page alone; other words reach other orgs too.
        const oldAbout = row.description && row.description.trim() ? row.description : null;
        if (oldAbout) {
            if (foldWords(oldAbout) === foldWords(aboutPlain)) {
                // The page drew Our face's plain words; a formatted About is drawn formatted again.
                if (tryParseTiptapJson(before.about) !== null) record('about', 'replaced', oldAbout, aboutPlain, pageSaw ? ['page'] : []);
            } else {
                record('about', 'replaced', oldAbout, aboutPlain, profileSeen());
            }
        } else if (aboutPlain) {
            record('about', 'added', null, aboutPlain, profileSeen());
        }
        // Tags.
        const oldTags = Array.isArray(row.focus_areas) ? row.focus_areas.filter((t): t is string => typeof t === 'string') : [];
        if (!sameTags(oldTags, tags)) record('tags', 'replaced', oldTags.length > 0 ? oldTags : null, tags, profileSeen());
    } else {
        // No row: the published page's plate drew its own picture; it becomes the logo, with a way back for visitors.
        const plate = textOf(page.profileImageUrl).trim();
        if (published && plate && plate !== before.iconUrl) record('logo', 'replaced', plate, before.iconUrl, ['page']);
    }

    // One row per field, in the notice's order.
    const order = UNDOABLE_FIELDS;
    rows.sort((a, b) => order.indexOf(a.field) - order.indexOf(b.field));
    return {
        hadRow,
        rows,
        cleanedTags,
        target: { tags, recruiting, discordUrl, rsiUrl, links, aboutPlain, clearClientInvite, lifted },
        copy,
    };
}

/**
 * Whether marking an org moved with nothing recorded (markMovedWithNothing: no profile row) loses nothing the move would say:
 * no row (the published page's own plate picture), no cleaned tag and no link lifted into its slot. Otherwise the step alone
 * moves the org, so its notice names each and Undo can put the picture back.
 */
export function moveHoldsNothing(plan: Pick<BrandMovePlan, 'rows' | 'cleanedTags' | 'target'>): boolean {
    return plan.rows.length === 0 && plan.cleanedTags.length === 0 && plan.target.lifted.length === 0;
}
