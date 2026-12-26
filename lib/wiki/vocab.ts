// Pure: no import, safe in the browser. The link node's vocabulary is lib/wiki/linkNode.ts; a page's words are
// lib/wiki/bodyText.ts.

/** A page's template (wiki_pages.template, wiki_page_drafts.template). Every v15 page is plain. */
export const WIKI_TEMPLATES = ['plain', 'doctrine', 'lore', 'reference', 'onboarding'] as const;
export type WikiTemplate = typeof WIKI_TEMPLATES[number];

/** A doctrine page's status (wiki_pages.doctrine_status): kept when the template changes, drawn only under doctrine. */
export const WIKI_DOCTRINE_STATUSES = ['current', 'superseded', 'draft'] as const;
export type WikiDoctrineStatus = typeof WIKI_DOCTRINE_STATUSES[number];

/** A reader's two taps: counts only ever leave. */
export const WIKI_MARK_KINDS = ['helped', 'stale'] as const;
export type WikiMarkKind = typeof WIKI_MARK_KINDS[number];

/** Why a page is out of date (wiki_page_marks.reason): an out-of-date mark's only. */
export const WIKI_STALE_REASONS = ['game_changed', 'not_how_we_do_it', 'specific'] as const;
export type WikiStaleReason = typeof WIKI_STALE_REASONS[number];

/** The template fields' bounds (034's CHECKs). */
export const WIKI_SUMMARY_MAX = 280;
export const WIKI_FACTS_MAX = 12;
export const WIKI_READING_MINUTES_MIN = 1;
export const WIKI_READING_MINUTES_MAX = 240;
export const WIKI_COVER_URL_MAX = 2048;
/** An out-of-date mark's note. */
export const WIKI_MARK_NOTE_MAX = 280;
/** A draft's title, and its body in bytes (the CHECK's twin of the server's byte cap). */
export const WIKI_DRAFT_TITLE_MAX = 200;
export const WIKI_DRAFT_BYTES_MAX = 524_288;
/** Reading minutes come from the page's words at this rate unless the writer sets them. */
export const WIKI_WORDS_PER_MINUTE = 200;
/** A page with pages under it is not deleted until they are moved (no count: a child may be unreadable). */
export const WIKI_DELETE_HAS_CHILDREN_WORDS = 'Move the pages under this one first.';
/** platform_daily deletes a draft not saved for this many days, and an editor's claim this old (a day). */
export const WIKI_DRAFT_RETENTION_DAYS = 90;
export const WIKI_EDIT_CLAIM_RETENTION_DAYS = 1;

const has = <T extends string>(list: readonly T[], x: unknown): x is T => typeof x === 'string' && (list as readonly string[]).includes(x);
export const isWikiTemplate = (x: unknown): x is WikiTemplate => has(WIKI_TEMPLATES, x);
export const isWikiDoctrineStatus = (x: unknown): x is WikiDoctrineStatus => has(WIKI_DOCTRINE_STATUSES, x);
export const isWikiMarkKind = (x: unknown): x is WikiMarkKind => has(WIKI_MARK_KINDS, x);
export const isWikiStaleReason = (x: unknown): x is WikiStaleReason => has(WIKI_STALE_REASONS, x);
