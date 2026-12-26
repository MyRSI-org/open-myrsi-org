import { parseAddress, type EntityKind } from '../../../../lib/addressable';
import type { WikiLinkKind } from '../../../../lib/wiki/linkNode';
import type { WikiDoctrineStatus, WikiTemplate } from '../../../../lib/wiki/vocab';
import type { WikiClassifyPreview, WikiDeletePreviewView, WikiDraft, WikiFact, WikiPage } from '../../../../types';
import { landStaffNoteBacklinks } from '../reader/wikiReaderModel';

// Authoring's pure half: what a page's settings send, the conversion offer's detection, and how each authoring read lands.
// No I/O.

/** A page's settings as its editor holds them: the template and its fields, the classification and the place. */
export interface WikiSettingsValue {
    template: WikiTemplate;
    summary: string;
    coverImageUrl: string | null;
    /** Each with its key while edited (a fact has no id; never sent). */
    facts: Array<WikiFact & { key: string }>;
    doctrineStatus: WikiDoctrineStatus | null;
    /** The writer's reading time, as typed ('' is none: the words decide). */
    readingMinutes: string;
    classificationLevel: number;
    markerIds: number[];
    parentPageId: string | null;
    menuStructureLocked: boolean;
    /** A house rule (a page's settings only; New page has none): Show this in Help, its screen, the answers it sits under. */
    showInHelp?: boolean;
    helpScreen?: string;
    helpAnswers?: string[];
}

/** The settings of a page as its row and its own read hold them (the read carries the cover and the facts). */
export function settingsOfPage(page: Omit<WikiPage, 'sortOrder'>, detail?: Pick<WikiPage, 'coverImageUrl' | 'facts' | 'readingMinutes' | 'showInHelp' | 'helpScreen' | 'helpAnswers'> | null): WikiSettingsValue {
    return {
        template: page.template ?? 'plain',
        summary: page.summary ?? '',
        coverImageUrl: detail?.coverImageUrl ?? page.coverImageUrl ?? null,
        facts: (detail?.facts ?? page.facts ?? []).map((f, n) => ({ label: f.label, value: f.value, key: `f${n}` })),
        doctrineStatus: page.doctrineStatus ?? null,
        readingMinutes: (detail?.readingMinutes ?? page.readingMinutes) ? String(detail?.readingMinutes ?? page.readingMinutes) : '',
        classificationLevel: page.classificationLevel,
        markerIds: (page.limitingMarkers ?? []).map((m) => m.id),
        parentPageId: page.parentPageId,
        menuStructureLocked: !!page.menuStructureLocked,
        showInHelp: detail?.showInHelp === true,
        helpScreen: detail?.helpScreen ?? '',
        helpAnswers: [...(detail?.helpAnswers ?? [])],
    };
}

const sameIds = (a: readonly number[], b: readonly number[]): boolean => {
    const x = [...a].sort((p, q) => p - q);
    const y = [...b].sort((p, q) => p - q);
    return x.length === y.length && x.every((v, i) => v === y[i]);
};
const sameFacts = (a: readonly WikiFact[], b: readonly WikiFact[]): boolean =>
    a.length === b.length && a.every((f, i) => f.label === b[i].label && f.value === b[i].value);

/** The reading time a save sends: a whole number, or null for none. */
export const minutesOf = (typed: string): number | null => {
    const t = typed.trim();
    if (t === '') return null;
    const n = Number(t);
    return Number.isInteger(n) ? n : Number.NaN;
};

/**
 * What a save sends of the settings: only what the writer changed since the editor opened (`opened`), so a save never
 * writes back a value someone else changed meanwhile. The level and caveats under their own names (the server's).
 */
export function settingsPatch(opened: WikiSettingsValue, now: WikiSettingsValue): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (now.template !== opened.template) out.template = now.template;
    if (now.summary.trim() !== opened.summary.trim()) out.summary = now.summary.trim();
    if (now.coverImageUrl !== opened.coverImageUrl) out.coverImageUrl = now.coverImageUrl ?? '';
    const facts = now.facts.filter((f) => f.label.trim() !== '' || f.value.trim() !== '');
    if (!sameFacts(facts, opened.facts)) out.facts = facts.map((f) => ({ label: f.label.trim(), value: f.value.trim() }));
    if (now.doctrineStatus !== opened.doctrineStatus) out.doctrineStatus = now.doctrineStatus ?? '';
    if (now.readingMinutes.trim() !== opened.readingMinutes.trim()) {
        // Not a whole number goes as typed, so the server's words say why (never NaN, which JSON sends as null: a clear).
        const m = minutesOf(now.readingMinutes);
        out.readingMinutes = m === null ? '' : Number.isNaN(m) ? now.readingMinutes.trim() : m;
    }
    if (now.classificationLevel !== opened.classificationLevel) out.classificationLevel = now.classificationLevel;
    if (!sameIds(now.markerIds, opened.markerIds)) out.markerIds = now.markerIds;
    if (now.parentPageId !== opened.parentPageId) out.parentPageId = now.parentPageId;
    if (now.menuStructureLocked !== opened.menuStructureLocked) out.menuStructureLocked = now.menuStructureLocked;
    // The house rule goes as its three fields together whenever any of them moved (the server checks them as one).
    const rule = (v: WikiSettingsValue) => ({ show: v.showInHelp === true, screen: v.helpScreen ?? '', answers: v.helpAnswers ?? [] });
    const was = rule(opened);
    const is = rule(now);
    if (is.show !== was.show || is.screen !== was.screen || is.answers.join(',') !== was.answers.join(',')) {
        out.showInHelp = is.show;
        out.helpScreen = is.screen === '' ? null : is.screen;
        out.helpAnswers = is.answers;
    }
    return out;
}

/**
 * The five templates as New page offers them (Wiki Redesign 1c): four frames for four jobs, and Plain, today's layout. A
 * template decides only what sits above the words; switching it later never touches them.
 */
export const WIKI_TEMPLATE_CHOICES: ReadonlyArray<{ value: WikiTemplate; title: string; sentence: string; consequence: string; icon: string }> = [
    { value: 'doctrine', title: 'Doctrine', icon: 'fa-shield-halved', sentence: 'A cover, a summary, an at-a-glance panel and a status. Answers "what do I do".', consequence: 'Current, superseded or draft' },
    { value: 'lore', title: 'Lore', icon: 'fa-feather', sentence: 'A full-width cover, a portrait infobox and a serif body. Answers "who are we".', consequence: 'In-fiction, never out of date' },
    { value: 'reference', title: 'Reference', icon: 'fa-table', sentence: 'No cover. Tables first, filterable and copyable. Answers "what\'s the number".', consequence: 'The checked-on date, prominent' },
    { value: 'onboarding', title: 'Onboarding', icon: 'fa-route', sentence: 'A short ordered path with a next step. Answers "what now".', consequence: 'Progress is the member\'s own' },
    { value: 'plain', title: 'Plain', icon: 'fa-file-lines', sentence: 'A title and the words, as every page before 16.0.', consequence: 'Choose a template any time later' },
];

// ── The conversion offer ────────────────────────────────────────────────────────────────────────────────────

/** The address kinds a link node can name (lib/addressable.ts ENTITY_VIEWS → lib/wiki/linkNode.ts WIKI_LINK_KINDS). */
const ADDRESS_LINK_KIND: Partial<Record<EntityKind, WikiLinkKind>> = {
    page: 'page', operation: 'operation', member: 'member', unit: 'unit', hull: 'hull', subject: 'subject', request: 'request',
};

/** A web link in the words that points at one of this app's records. */
export interface UrlConversion { kind: WikiLinkKind; id: string; words: string }

interface DocNode { type?: string; text?: string; marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>; content?: DocNode[]; attrs?: Record<string, unknown> }

/** The record an address names, when it is this app's own address (`origin`) and names a kind a link node can hold. */
export function recordOfHref(href: unknown, origin: string): { kind: WikiLinkKind; id: string } | null {
    if (typeof href !== 'string' || href === '') return null;
    let url: URL;
    try {
        url = new URL(href, origin);
    } catch {
        return null;
    }
    if (url.origin !== new URL(origin).origin) return null;
    const entity = parseAddress(url.search).entity;
    const kind = entity ? ADDRESS_LINK_KIND[entity.kind] : undefined;
    return kind && entity ? { kind, id: String(entity.id) } : null;
}

const linkHref = (node: DocNode): unknown => node.marks?.find((m) => m.type === 'link')?.attrs?.href;

/** Every web link in a document that points at one of this app's records, in document order (one per run of words). */
export function urlConversions(doc: unknown, origin: string): UrlConversion[] {
    const out: UrlConversion[] = [];
    const walk = (node: DocNode | undefined) => {
        if (!node || typeof node !== 'object') return;
        const kids = Array.isArray(node.content) ? node.content : [];
        for (let i = 0; i < kids.length; i += 1) {
            const kid = kids[i];
            const record = kid?.type === 'text' ? recordOfHref(linkHref(kid), origin) : null;
            if (record) {
                // One link is the run of text nodes under the same address (bold inside a link splits it into several).
                let words = kid.text ?? '';
                while (i + 1 < kids.length && kids[i + 1]?.type === 'text' && linkHref(kids[i + 1]) === linkHref(kid)) {
                    i += 1;
                    words += kids[i].text ?? '';
                }
                out.push({ ...record, words: words.trim() });
            } else {
                walk(kid);
            }
        }
    };
    walk(doc as DocNode);
    return out;
}

/**
 * The document with each such link made a link node (`{ kind, id, label, title }` with the link's words; no nid, which the
 * server gives). The server checks every new node as it checks a picked one: a target not in the org, or one the writer
 * may not see, is saved as words.
 */
export function convertUrlLinks(doc: unknown, origin: string): unknown {
    const map = (node: DocNode): DocNode => {
        if (!node || typeof node !== 'object' || !Array.isArray(node.content)) return node;
        const kids = node.content;
        const next: DocNode[] = [];
        for (let i = 0; i < kids.length; i += 1) {
            const kid = kids[i];
            const record = kid?.type === 'text' ? recordOfHref(linkHref(kid), origin) : null;
            if (!record) {
                next.push(map(kid));
                continue;
            }
            let words = kid.text ?? '';
            while (i + 1 < kids.length && kids[i + 1]?.type === 'text' && linkHref(kids[i + 1]) === linkHref(kid)) {
                i += 1;
                words += kids[i].text ?? '';
            }
            const label = words.trim().slice(0, 200);
            next.push({ type: 'wikilink', attrs: { kind: record.kind, id: record.id, label, title: label } });
        }
        return { ...node, content: next };
    };
    return map(doc as DocNode);
}

/** "3 links here point at records. Convert them?" */
export function conversionWords(n: number): string {
    return n === 1 ? '1 link here points at a record. Convert it?' : `${n} links here point at records. Convert them?`;
}

// ── The words of a document, for "Copy my version out" ───────────────────────────────────────────────────────────────

const BLOCKS = new Set(['paragraph', 'heading', 'blockquote', 'listItem', 'taskItem', 'codeBlock', 'tableRow', 'detailsSummary', 'callout']);

/** A document's words as plain text, a block a line; a link node by the words it shows. */
export function docPlainText(doc: unknown): string {
    const lines: string[] = [];
    let line = '';
    const walk = (node: DocNode | undefined) => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'text') { line += node.text ?? ''; return; }
        if (node.type === 'wikilink') {
            const a = node.attrs ?? {};
            line += String(a.title ?? a.label ?? '');
            return;
        }
        if (node.type === 'hardBreak') { line += '\n'; return; }
        for (const kid of node.content ?? []) walk(kid);
        if (node.type && BLOCKS.has(node.type)) {
            lines.push(line);
            line = '';
        }
    };
    walk(doc as DocNode);
    if (line) lines.push(line);
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ── How each authoring read lands ────────────────────────────────────────────────────────────────────────────────────

/** The classify panel's state: the server's answer as it came (names only when it sent them), or why there is none. */
export type ClassifyState =
    | { status: 'loading' }
    | { status: 'names'; readers: number; memberIds: number[]; more: number }
    | { status: 'count'; readers: number }
    | { status: 'cut' }
    | { status: 'unavailable' };

export function landClassify(body: unknown): ClassifyState {
    const p = body && typeof body === 'object' ? (body as { wikiClassifyPreview?: unknown }).wikiClassifyPreview : null;
    if (!p || typeof p !== 'object') return { status: 'unavailable' };
    const preview = p as WikiClassifyPreview;
    if (preview.readers === null || typeof preview.readers !== 'number') return preview.reason === 'cut' ? { status: 'cut' } : { status: 'unavailable' };
    if (Array.isArray(preview.memberIds)) {
        const ids = preview.memberIds.filter((n) => Number.isSafeInteger(n));
        return { status: 'names', readers: preview.readers, memberIds: ids, more: Math.max(0, Number(preview.memberIdsMore) || 0) };
    }
    return { status: 'count', readers: preview.readers };
}

export const readersWords = (n: number): string => (n === 1 ? '1 member can read it' : `${n.toLocaleString('en-GB')} members can read it`);

/** The delete dialog's preview as it landed: null is the one 404 (the page is gone or not theirs). */
export function landDeletePreview(body: unknown): WikiDeletePreviewView | null | 'bad' {
    if (body === null) return null;
    const p = body && typeof body === 'object' ? (body as { wikiDeletePreview?: unknown }).wikiDeletePreview : null;
    if (!p || typeof p !== 'object') return 'bad';
    const v = p as WikiDeletePreviewView;
    return {
        linkedFrom: Array.isArray(v.linkedFrom) ? v.linkedFrom.filter((r) => r && typeof r.id === 'string' && typeof r.title === 'string') : [],
        linkedFromMore: Math.max(0, Number(v.linkedFromMore) || 0),
        withheld: Math.max(0, Number(v.withheld) || 0),
        hasChildren: v.hasChildren === true,
        cut: v.cut === true,
        // Linked from's Staff notes as the server read them for this viewer; anything not in its shape is Unavailable.
        staffNotes: landStaffNoteBacklinks(v.staffNotes) ?? { state: 'unavailable' },
    };
}

export const withheldLinkWords = (n: number): string => (n === 1 ? '1 page you cannot read links here' : `${n} pages you cannot read link here`);

/** The member's own draft of a page, as `wiki_drafts&page=` answers it (null: none they are shown). */
export function landPageDraft(body: unknown, pageId: string): WikiDraft | null {
    const v = body && typeof body === 'object' ? (body as { wikiDrafts?: { draft?: unknown } }).wikiDrafts : null;
    const d = v?.draft;
    if (!d || typeof d !== 'object') return null;
    const draft = d as WikiDraft;
    return draft.pageId === pageId && typeof draft.savedAt === 'string' ? draft : null;
}

// ── What an opened draft's save names (the version and the classification its words were read at) ───────────────────

/** The classification an editor's words were read at: the page's level and caveats as its read held them. */
export interface WikiSeenClassification { level: number; markerIds: number[] }

/**
 * What a save measures against: the version the words were read at (`stamp`), the classification they were read at
 * (`seen`), and whether this tab can vouch for that classification. A save that cannot (`vouched: false`) is never sent
 * as an overwrite.
 */
export interface WikiSaveBasis { stamp: string | null; seen: WikiSeenClassification; vouched: boolean }

const sameInstant = (a: string | null | undefined, b: string | null | undefined): boolean =>
    typeof a === 'string' && typeof b === 'string' && Number.isFinite(Date.parse(a)) && Date.parse(a) === Date.parse(b);

/**
 * The basis a draft's save names once it is opened: always the draft's OWN version (a page saved after it answers the
 * conflict dialog). Its classification is the one its row keeps (045: what the editor last showed its author, in any tab);
 * else, when the draft names the very version the editor just read, that read's (nothing was saved between, so nothing
 * moved); else it is unknown, and the save is not vouched for: a conflict offers no Overwrite anyway. A draft naming no
 * version names none (the server refuses a save that names no version).
 */
export function draftSaveBasis(draft: Pick<WikiDraft, 'baseUpdatedAt' | 'seen'>, read: { stamp: string; seen: WikiSeenClassification }): WikiSaveBasis {
    const stamp = draft.baseUpdatedAt ?? null;
    if (draft.seen && stamp !== null) return { stamp, seen: draft.seen, vouched: true };
    if (sameInstant(stamp, read.stamp)) return { stamp, seen: read.seen, vouched: true };
    return { stamp, seen: read.seen, vouched: false };
}
