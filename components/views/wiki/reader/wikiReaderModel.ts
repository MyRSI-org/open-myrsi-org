// The reader's words and shapes. Pure: no I/O, no React, nothing from the server tree
// (tests/clientProgramBoundary.test.ts), so each rule here is tested on its own.
import type {
    LimitingMarker, SecurityClearance, WikiBacklink, WikiLessonBacklink, WikiLessonBacklinks, WikiOperationBacklink, WikiOperationBacklinks, WikiPage,
    WikiStaffNoteBacklink, WikiStaffNoteBacklinks, WikiStaleReason, WikiStaleReasonRow,
} from '../../../../types';
import { WIKI_WORDS_PER_MINUTE, isWikiDoctrineStatus, isWikiTemplate, type WikiDoctrineStatus, type WikiTemplate } from '../../../../lib/wiki/vocab';
import { moduleOn } from '../../../../lib/modules';

/** What each link kind is called on screen (the redaction says it: "Wiki page · not available to you"). */
export const WIKI_LINK_KIND_WORDS: Readonly<Record<string, string>> = {
    page: 'Wiki page', operation: 'Operation', member: 'Member', unit: 'Unit', hull: 'Hull', subject: 'Subject',
    record: 'Record', request: 'Request', course: 'Course', ship: 'Ship', blueprint: 'Blueprint', item: 'Item',
};

/** The glyph of a kind's chip. */
export const WIKI_LINK_KIND_ICONS: Readonly<Record<string, string>> = {
    page: 'fa-file-lines', operation: 'fa-crosshairs', member: 'fa-user', unit: 'fa-sitemap', hull: 'fa-shuttle-space',
    subject: 'fa-user-secret', record: 'fa-folder-open', request: 'fa-life-ring', course: 'fa-graduation-cap',
    ship: 'fa-rocket', blueprint: 'fa-scroll', item: 'fa-box',
};

/**
 * The four shapes a projected link node arrives in (lib/db/wikiLinks.ts): live `{ kind, id, nid, title, meta }`, red
 * `{ kind: 'page', nid, label }`, removed `{ kind, nid, state: 'removed' }`, withheld `{ kind, nid }`. Anything that
 * is not plainly live, red or removed is withheld: the chip then shows its kind and nothing else.
 */
export type WikiLinkShape =
    | { shape: 'live'; kind: string; id: string; title: string; meta: string | null }
    | { shape: 'red'; label: string }
    | { shape: 'removed'; kind: string }
    | { shape: 'withheld'; kind: string };

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

export function wikiLinkShapeOf(attrs: Record<string, unknown> | null | undefined): WikiLinkShape {
    const a = attrs ?? {};
    const kind = typeof a.kind === 'string' && a.kind in WIKI_LINK_KIND_WORDS ? a.kind : 'page';
    const id = str(a.id);
    const title = str(a.title);
    if (id && title) return { shape: 'live', kind, id, title, meta: str(a.meta) };
    if (a.state === 'removed') return { shape: 'removed', kind };
    const label = str(a.label);
    if (kind === 'page' && !id && label) return { shape: 'red', label };
    return { shape: 'withheld', kind };
}

/** The uniform redaction's words: the kind and nothing else. */
export const withheldWords = (kind: string): string => `${WIKI_LINK_KIND_WORDS[kind] ?? 'Link'} · not available to you`;
export const removedWords = (kind: string): string => `${WIKI_LINK_KIND_WORDS[kind] ?? 'Link'} · removed`;

/** The five frames: a template decides only what sits above the body. */
export const WIKI_FRAME_BADGE: Readonly<Record<Exclude<WikiTemplate, 'plain'>, string>> = {
    doctrine: 'Doctrine', lore: 'Lore', reference: 'Reference', onboarding: 'Onboarding',
};

export const DOCTRINE_STATUS_WORDS: Readonly<Record<WikiDoctrineStatus, { words: string; tone: 'ok' | 'warn' | 'neutral' }>> = {
    current: { words: 'Current', tone: 'ok' },
    superseded: { words: 'Superseded', tone: 'warn' },
    draft: { words: 'Draft', tone: 'neutral' },
};

/** A classified page: a level above 0 or any caveat. Its body, stamp and chips carry the capture marking. */
export const isClassifiedPage = (page: Pick<WikiPage, 'classificationLevel' | 'limitingMarkers'>): boolean =>
    page.classificationLevel > 0 || (page.limitingMarkers?.length ?? 0) > 0;

/** The clearance's name as WikiPageContent always resolved it. */
export function clearanceName(level: number, clearances: readonly Pick<SecurityClearance, 'level' | 'name'>[]): string {
    return clearances.find((c) => c.level === level)?.name || (level === 0 ? 'Unclassified' : `Level ${level}`);
}

/** The stamp a template frame draws: "Open to all members", else "Restricted · Clearance 2 · NOFORN". */
export function classificationWords(level: number, markers: readonly Pick<LimitingMarker, 'code' | 'name'>[] | undefined,
    clearances: readonly Pick<SecurityClearance, 'level' | 'name'>[]): string {
    const codes = (markers ?? []).map((m) => m.code || m.name).filter(Boolean);
    if (level <= 0 && codes.length === 0) return 'Open to all members';
    const parts = level > 0 ? [`${clearanceName(level, clearances)} · Clearance ${level}`] : [];
    return [...parts, ...codes].join(' · ');
}

/** "today", "yesterday", "6 days ago"; past a month, the date. */
export function editedAgoWords(iso: string | null | undefined, now: number, date: (iso: string) => string): string | null {
    if (!iso) return null;
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return null;
    const days = Math.floor(Math.max(0, now - t) / 86_400_000);
    if (days === 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 31) return `${days} days ago`;
    return `on ${date(iso)}`;
}

export const peopleWords = (n: number): string => (n === 1 ? '1 person' : `${n} people`);

/** The reading time: the writer's override, else the words at 200 a minute, at least 1. */
export function readingMinutesOf(page: Pick<WikiPage, 'readingMinutes' | 'wordCount'>): number {
    if (typeof page.readingMinutes === 'number' && page.readingMinutes > 0) return page.readingMinutes;
    return Math.max(1, Math.ceil((page.wordCount ?? 0) / WIKI_WORDS_PER_MINUTE));
}

/** What a live reading card carries beside its title (lib/db/wikiReading.ts, `WikiReadingCardFacts`), checked. */
export interface ReadingCardFacts { template: WikiTemplate; status: WikiDoctrineStatus | null; minutes: number | null; flagged: boolean }

export function readingCardFactsOf(attrs: Record<string, unknown> | null | undefined): ReadingCardFacts {
    const a = attrs ?? {};
    const minutes = Number(a.minutes);
    return {
        template: isWikiTemplate(a.template) ? a.template : 'plain',
        status: isWikiDoctrineStatus(a.status) ? a.status : null,
        minutes: Number.isInteger(minutes) && minutes > 0 ? minutes : null,
        flagged: a.flagged === true || a.flagged === 'true',
    };
}

/** The card's facts line (1q: "Doctrine · current · 4 min"): the template, a doctrine page's status, the minutes. */
export function readingCardMetaWords(f: ReadingCardFacts): Array<{ key: string; words: string; tone: 'ok' | 'warn' | 'neutral' }> {
    const out: Array<{ key: string; words: string; tone: 'ok' | 'warn' | 'neutral' }> = [
        { key: 'template', words: f.template === 'plain' ? 'Page' : WIKI_FRAME_BADGE[f.template], tone: 'neutral' },
    ];
    if (f.template === 'doctrine' && f.status) out.push({ key: 'status', ...DOCTRINE_STATUS_WORDS[f.status] });
    if (f.minutes !== null) out.push({ key: 'minutes', words: `${f.minutes} min`, tone: 'neutral' });
    return out;
}

/** Linked from's Lessons as the page read sent them, checked; anything not in its shape reads Unavailable. */
export function landLessonBacklinks(raw: unknown): WikiLessonBacklinks | undefined {
    if (raw === undefined) return undefined;
    const v = raw as { state?: unknown; items?: unknown; more?: unknown } | null;
    if (!v || v.state !== 'ok' || !Array.isArray(v.items)) return { state: 'unavailable' };
    const items = v.items.filter((l): l is WikiLessonBacklink => !!l && typeof l === 'object'
        && Number.isSafeInteger((l as WikiLessonBacklink).lessonId) && typeof (l as WikiLessonBacklink).title === 'string'
        && typeof (l as WikiLessonBacklink).courseId === 'string' && typeof (l as WikiLessonBacklink).courseTitle === 'string');
    return { state: 'ok', items: items.map((l) => ({ ...l, required: l.required === true })), more: Math.max(0, Math.trunc(Number(v.more)) || 0) };
}

/** Linked from's Operations as the page read sent it; anything else is Unavailable, never an empty list. */
export function landOperationBacklinks(raw: unknown): WikiOperationBacklinks | undefined {
    if (raw === undefined) return undefined;
    const v = raw as { state?: unknown; items?: unknown; more?: unknown } | null;
    if (!v || v.state !== 'ok' || !Array.isArray(v.items)) return { state: 'unavailable' };
    const items = v.items.filter((o): o is WikiOperationBacklink => !!o && typeof o === 'object'
        && typeof (o as WikiOperationBacklink).operationId === 'string' && typeof (o as WikiOperationBacklink).name === 'string');
    return {
        state: 'ok',
        items: items.map((o) => ({ ...o, status: typeof o.status === 'string' ? o.status : null, order: o.order === true, debrief: o.debrief === true })),
        more: Math.max(0, Math.trunc(Number(v.more)) || 0),
        cut: (v as { cut?: unknown }).cut === true,
    };
}

/** Where an operation links the page. */
export const operationBacklinkWhere = (o: Pick<WikiOperationBacklink, 'order' | 'debrief'>): string =>
    (o.order && o.debrief ? 'in the order and the debrief' : o.debrief ? 'in the debrief' : 'in the order');

/**
 * Linked from's Staff notes as the page read sent it; anything else is Unavailable, never an empty list. A member is
 * kept only with a note named (the server counts each note only where the reader could read it).
 */
export function landStaffNoteBacklinks(raw: unknown): WikiStaffNoteBacklinks | undefined {
    if (raw === undefined) return undefined;
    const v = raw as { state?: unknown; items?: unknown; more?: unknown } | null;
    if (!v || v.state !== 'ok' || !Array.isArray(v.items)) return { state: 'unavailable' };
    const items = v.items
        .filter((m): m is WikiStaffNoteBacklink => !!m && typeof m === 'object'
            && Number.isSafeInteger((m as WikiStaffNoteBacklink).memberId) && typeof (m as WikiStaffNoteBacklink).name === 'string')
        .map((m) => ({ memberId: m.memberId, name: m.name, admin: m.admin === true, personnel: m.personnel === true }))
        .filter((m) => m.admin || m.personnel);
    return { state: 'ok', items, more: Math.max(0, Math.trunc(Number(v.more)) || 0), cut: (v as { cut?: unknown }).cut === true };
}

/** Which of a member's staff notes link the page. */
export const staffNoteBacklinkWhere = (m: Pick<WikiStaffNoteBacklink, 'admin' | 'personnel'>): string =>
    (m.admin && m.personnel ? 'in the admin and personnel notes' : m.admin ? 'in the admin notes' : 'in the personnel notes');

/** A body long enough that its off-screen blocks are left unpainted (1m, content-visibility). */
export const WIKI_LONG_BODY_WORDS = 1500;
export const isLongBody = (wordCount: number | undefined): boolean => (wordCount ?? 0) >= WIKI_LONG_BODY_WORDS;

/** The reason sheet's three answers (1h), in its order. */
export const STALE_REASON_WORDS: Readonly<Record<WikiStaleReason, string>> = {
    game_changed: 'The game changed',
    not_how_we_do_it: "We don't do it this way any more",
    specific: 'Something specific is wrong…',
};
export const STALE_REASON_ORDER: readonly WikiStaleReason[] = ['game_changed', 'not_how_we_do_it', 'specific'];

/** What editors are told: each reason given and how often, then the notes, newest first. Never who. */
export function staleReasonsSummary(rows: readonly WikiStaleReasonRow[]): { reasons: Array<{ reason: WikiStaleReason; count: number }>; notes: Array<{ key: string; text: string }> } {
    const counts = new Map<WikiStaleReason, number>();
    const notes: Array<{ key: string; text: string }> = [];
    const seen = new Map<string, number>();
    for (const r of rows) {
        if (r.reason) counts.set(r.reason, (counts.get(r.reason) ?? 0) + 1);
        const text = r.note?.trim();
        if (text) { const nth = (seen.get(text) ?? 0) + 1; seen.set(text, nth); notes.push({ key: `${nth}:${text}`, text }); }
    }
    return { reasons: STALE_REASON_ORDER.flatMap((reason) => { const count = counts.get(reason); return count ? [{ reason, count }] : []; }), notes };
}

/** A tree's top-level ancestor of a page, as the reader's tree holds it (a page listed apart has none). */
function sectionOf(pageId: string, byId: ReadonlyMap<string, WikiPage>): WikiPage | null {
    let cur = byId.get(pageId);
    if (!cur || cur.elsewhere) return null;
    const seen = new Set<string>();
    while (cur && cur.parentPageId && !seen.has(cur.id)) {
        seen.add(cur.id);
        const up = byId.get(cur.parentPageId);
        if (!up) return null;
        cur = up;
    }
    return cur ?? null;
}

/**
 * Linked from, grouped by the section of the reader's tree each source sits in (1f): a source at the top level is its
 * own section's page; one the tree does not place is "Elsewhere in the wiki". Groups keep the order their first source
 * arrived in (the server's: most recently updated first).
 */
export function groupLinkedFrom(items: readonly WikiBacklink[], pages: readonly WikiPage[]): Array<{ key: string; label: string; items: WikiBacklink[] }> {
    const byId = new Map(pages.map((p) => [p.id, p]));
    const groups: Array<{ key: string; label: string; items: WikiBacklink[] }> = [];
    const at = new Map<string, { key: string; label: string; items: WikiBacklink[] }>();
    for (const it of items) {
        const sec = sectionOf(it.id, byId);
        const key = sec ? sec.id : '';
        const label = sec ? sec.title : 'Elsewhere in the wiki';
        let group = at.get(key);
        if (group === undefined) { group = { key, label, items: [] }; at.set(key, group); groups.push(group); }
        group.items.push(it);
    }
    return groups;
}

/** The withheld count in place: "1 page you cannot read links here". */
export const withheldBacklinkWords = (n: number): string =>
    (n === 1 ? '1 page you cannot read links here' : `${n} pages you cannot read link here`);

/**
 * The page's crumbs in the reader's tree: its readable ancestors, top first, then itself. `classified` on each with a level or
 * a caveat: its title is drawn out of a report's picture.
 */
export function pageTrail(
    page: Pick<WikiPage, 'id' | 'parentPageId' | 'title' | 'classificationLevel' | 'limitingMarkers'>,
    pages: readonly WikiPage[],
): Array<{ id: string; title: string; classified: boolean }> {
    const byId = new Map(pages.map((p) => [p.id, p]));
    const chain: Array<{ id: string; title: string; classified: boolean }> = [{ id: page.id, title: page.title, classified: isClassifiedPage(page) }];
    const seen = new Set<string>([page.id]);
    let up = page.parentPageId ? byId.get(page.parentPageId) : undefined;
    while (up && !seen.has(up.id)) {
        seen.add(up.id);
        chain.unshift({ id: up.id, title: up.title, classified: isClassifiedPage(up) });
        up = up.parentPageId ? byId.get(up.parentPageId) : undefined;
    }
    return chain;
}

/** A reference table as text for Copy: cells by tabs, rows by lines, the header row included. */
export function tableText(rows: readonly (readonly string[])[]): string {
    return rows.map((cells) => cells.map((c) => c.replace(/\s+/g, ' ').trim()).join('\t')).join('\n');
}

/** Which body rows a filter hides (never a header row): the 1-based places among the table's rows. */
export function hiddenTableRows(rows: readonly { text: string; header: boolean }[], query: string): number[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const out: number[] = [];
    rows.forEach((r, i) => { if (!r.header && !r.text.toLowerCase().includes(q)) out.push(i + 1); });
    return out;
}

/** An infobox's facts with a key each (a fact is a pair with no id; two may share a label). */
export function keyedFacts<T extends { label: string; value: string }>(facts: readonly T[]): Array<T & { key: string }> {
    const seen = new Map<string, number>();
    return facts.map((f) => {
        const base = `${f.label}\u0000${f.value}`;
        const nth = (seen.get(base) ?? 0) + 1;
        seen.set(base, nth);
        return { ...f, key: `${nth}:${base}` };
    });
}

/** The module's fact: the pages the reader may read, as the tree's meta measured them ("+" when the list was cut). */
export const wikiPagesWords = (n: number, floor: boolean): string =>
    `${n.toLocaleString('en-GB')}${floor ? '+' : ''} ${n === 1 && !floor ? 'page' : 'pages'}`;

/**
 * The redaction's door, Request clearance, is drawn only for a member who may file one: where Me › Requests is drawn
 * (People Ops on, never a Client: personnel/record/requestsModel.ts requestsTabShown), the one place a clearance request
 * is made. Nothing about the page it hides decides it.
 */
export const wikiClearanceDoorOpen = (features: Parameters<typeof moduleOn>[0], isClient: boolean): boolean =>
    !isClient && moduleOn(features, 'hr');
