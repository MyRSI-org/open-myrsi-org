// Text and links as if they had been typed here: every row of a file goes through the app's own cleaners before the database sees it.
// Old rows at myrsi.org can be older than today's cleaners. Every column that holds JSON, an address or an icon has its line in
// CLEAN.
import { normalizeHexColor } from '../color.js';
import { cleanDisplayName } from '../displayName.js';
import { PICTURE_NAME_RE, PICTURE_REF_PREFIX } from '../exportSeal.js';
import { sanitizeRichHtml } from '../htmlSanitize.js';
import { sanitizeImageUrlOrLocalPath, sanitizeMemberAvatarUrl } from '../imageUrl.js';
import { sanitizePublicLinkUrl } from '../linkUrl.js';
import { isNotificationLink } from '../notificationSpine.js';
import { scrubSecretishKeys } from '../secretKeyNames.js';
import { mapImageSrcs, sanitizeTiptapJson, tryParseTiptapJson, type TiptapValidatorMode } from '../tiptapValidate.js';

type Row = Record<string, unknown>;
type Clean = (value: unknown, row: Row) => unknown;

/** A picture that is in the file, by the name myrsi.org gave it. Never one of the pictures of help reports. */
const isPicture = (v: unknown): v is string => typeof v === 'string' && v.startsWith(PICTURE_REF_PREFIX)
    && PICTURE_NAME_RE.test(v.slice(PICTURE_REF_PREFIX.length)) && !v.startsWith(`${PICTURE_REF_PREFIX}support/`);

export const image: Clean = (v) => (isPicture(v) ? v : sanitizeImageUrlOrLocalPath(v));
/** An address of a time when http was taken is asked for over https. */
export const link: Clean = (v) => sanitizePublicLinkUrl(v) ?? (typeof v === 'string' && /^http:\/\//i.test(v.trim()) ? sanitizePublicLinkUrl(v.trim().replace(/^http/i, 'https')) : null);
const links: Clean = (v) => (Array.isArray(v) ? v.map((x) => link(x, {})).filter((x) => x !== null) : null);
/** The name of an icon: words that can be a class and nothing else. */
const icon: Clean = (v) => (typeof v === 'string' && v.length <= 100 && !/[<>()[\]{}"'`;\\\p{Cc}]/u.test(v) ? v : null);
const orEmpty = (clean: Clean): Clean => (v, r) => clean(v, r) ?? '';
const person = (fallback: (row: Row) => string | null): Clean => (v, r) => (v === null ? null : cleanDisplayName(v) || fallback(r));

/** Carries a picture's name through a cleaner that reads addresses. */
const STAND_IN = 'https://picture.invalid/';
/** What a document says, for one that no cleaner can take: the words stay, the layout goes. */
function wordsOnly(doc: unknown): unknown {
    const said: string[] = [];
    const todo: unknown[] = [doc];
    while (todo.length > 0 && said.length < 5_000) {
        const n = todo.pop() as { text?: unknown; content?: unknown } | null;
        if (n === null || typeof n !== 'object') continue;
        if (typeof n.text === 'string' && n.text !== '') said.push(n.text);
        if (Array.isArray(n.content)) for (let i = n.content.length - 1; i >= 0; i -= 1) todo.push(n.content[i]);
    }
    return { type: 'doc', content: said.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) };
}
function cleanDoc(doc: unknown, mode: TiptapValidatorMode): unknown {
    let clean: unknown;
    try {
        clean = sanitizeTiptapJson(mapImageSrcs(doc, (src) => (isPicture(src) ? STAND_IN + src.slice(PICTURE_REF_PREFIX.length) : String(src).startsWith(PICTURE_REF_PREFIX) ? null : src)), mode, 'hold');
    } catch {
        clean = wordsOnly(doc);
    }
    return mapImageSrcs(clean, (src) => {
        if (!src.startsWith(STAND_IN)) return src;
        const ref = PICTURE_REF_PREFIX + src.slice(STAND_IN.length);
        return isPicture(ref) ? ref : null;
    });
}
/** A document as an object, or as the text of one. Text that is no document is text. */
export const doc = (mode: TiptapValidatorMode): Clean => (v) => {
    if (typeof v === 'string') {
        const parsed: unknown = tryParseTiptapJson(v);
        return parsed === null ? v : JSON.stringify(cleanDoc(parsed, mode));
    }
    return v === null || typeof v !== 'object' ? null : cleanDoc(v, mode);
};

const ADDRESS_KEY = /(?:ur[il]|href|src|link)$/i;
const NEVER_KEY = new Set(['__proto__', 'constructor', 'prototype']);
/** Any other JSON, rebuilt: what is stored under the name of an address is one, or nothing. */
export const json: Clean = (v) => {
    if (Array.isArray(v)) return v.map((x) => json(x, {}));
    if (v === null || typeof v !== 'object') return v;
    const out: Row = {};
    for (const [k, x] of Object.entries(v)) {
        if (NEVER_KEY.has(k)) continue;
        out[k] = typeof x === 'string' && x !== '' && ADDRESS_KEY.test(k) ? link(x, {}) ?? '' : json(x, {});
    }
    return out;
};

const IMAGE_SETTINGS = new Set(['iconUrl', 'imageUrl', 'faviconUrl', 'pwaIconUrl', 'heroImageUrl', 'profileImageUrl', 'backgroundImageUrl']);
const DOC_SETTINGS: Readonly<Record<string, TiptapValidatorMode>> = { blurb: 'minimal', welcomeContent: 'wiki' };
/** A settings row: by the name of each field, as the pages that write them do. */
function setting(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(setting);
    if (value === null || typeof value !== 'object') return value;
    const out: Row = {};
    for (const [k, v] of Object.entries(value)) {
        if (NEVER_KEY.has(k)) continue;
        if (IMAGE_SETTINGS.has(k)) out[k] = image(v, {}) ?? '';
        else if (Object.hasOwn(DOC_SETTINGS, k)) out[k] = doc(DOC_SETTINGS[k])(v, {});
        else if (k === 'termsOfService') out[k] = sanitizeRichHtml(v);
        else if (k === 'accent' || /colou?r$/i.test(k)) { const c = normalizeHexColor(v); if (c) out[k] = c; }
        else if (k === 'surface') { if (v === 'dark' || v === 'light') out[k] = v; }
        else if (typeof v === 'string' && v !== '' && ADDRESS_KEY.test(k)) out[k] = link(v, {}) ?? '';
        else out[k] = setting(v);
    }
    return out;
}
const settings: Clean = (v, row) => {
    const out = setting(v) as Row;
    if (row.key === 'brandingConfig' && out && typeof out === 'object' && 'name' in out) out.name = cleanDisplayName(out.name);
    if (out && typeof out === 'object') scrubSecretishKeys(out);
    return out;
};

/** Every column with something to clean. `text`: a list of plain words, or plain text, which the app draws as text. */
const text: Clean = (v) => v;
export const CLEAN: Readonly<Record<string, Readonly<Record<string, Clean>>>> = {
    announcements: { audience: text },
    certifications: { icon, image_url: image },
    commendations: { icon, image_url: image },
    external_tools: { audience: text, icon: orEmpty(icon), url: orEmpty(link) },
    government_branches: { icon },
    government_configs: { constitution_content: doc('wiki'), tabs: text },
    quartermaster_catalog: { attributes: json, screenshot_url: image, store_url: link, thumbnail_url: image, wiki_url: link },
    ranks: { icon_url: image },
    service_types: { icon },
    settings: { value: settings },
    specialization_tags: { icon, image_url: image },
    // Opened by nothing: the database puts `imported:` before it, and the page shows it as text ("Add these feeds again")
    trusted_intel_feeds: { url: text },
    units: { banner_url: image, linked_channel_id: text, logo_url: image },
    personnel_positions: { icon },
    users: { avatar_refreshed_at: text, avatar_url: sanitizeMemberAvatarUrl, display_name: person(() => null), name: person((r) => `Member ${String(r.id)}`) },
    academy_courses: { icon, image_url: image },
    blueprints: { reference_url: link },
    fleet_groups: { icon },
    government_motions: { description: doc('wiki'), restricted_to_position_ids: text },
    government_positions: { icon, permissions_granted: text },
    hr_job_postings: { requirements: text },
    member_profiles: { languages: text },
    notifications: { link: (v) => (isNotificationLink(v) ? v : null), metadata: json },
    operation_templates: { payload: json },
    operations: { additional_location_texts: text, closed_hulls: json, closed_spans: json, comms_plan: json, split_basis: json },
    support_reports: { envelope: json },
    wiki_pages: { content: doc('wikiPage'), cover_image_url: image, facts: json, help_answers: text },
    government_legislation: { body: doc('wiki') },
    government_legislation_comments: { content: doc('wiki') },
    hr_applications: { applicant_name: person(() => 'Applicant'), linked_user_id: text, vetting_data: json },
    operation_board_elements: { data: json },
    operation_command_nodes: { icon },
    service_requests: { secondary_client_handles: text },
    academy_lessons: { content: doc('lesson'), video_url: link },
    comms_nets: { url: link },
    government_cases: { links: json },
    hr_application_logs: { link_id: text, link_source: text, named_user_ids: text },
    intel_reports: { evidence_urls: links, tags: text },
    treasury_statements: { accounts: json },
    sanction_actions: { params: json },
    government_case_draws: { drawn: text, eligible: text },
    marketplace_listings: { tags: text },
};

/** The rows as they may be stored. `changed`: how many values are not what the file had, for the log. */
export function cleanRows(table: string, rows: readonly Row[]): { rows: Row[]; changed: number } {
    const rules = Object.hasOwn(CLEAN, table) ? Object.entries(CLEAN[table]).filter(([, clean]) => clean !== text) : [];
    if (rules.length === 0) return { rows: [...rows], changed: 0 };
    let changed = 0;
    return {
        rows: rows.map((row) => {
            const out = { ...row };
            for (const [column, clean] of rules) {
                if (!(column in row) || row[column] === null) continue;
                out[column] = clean(row[column], row);
                if (JSON.stringify(out[column]) !== JSON.stringify(row[column])) changed += 1;
            }
            return out;
        }),
        changed,
    };
}

/** The header as it may be stored and shown, or null when it names no org. */
export function cleanHeader(header: Row): Row | null {
    const org = header.sourceOrg as Row | null | undefined;
    if (org === null || typeof org !== 'object' || typeof org.address !== 'string' || !/^[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,4}$/.test(org.address)) return null;
    return { ...header, sourceOrg: { ...org, name: cleanDisplayName(org.name) || org.address.split('.')[0] } };
}
