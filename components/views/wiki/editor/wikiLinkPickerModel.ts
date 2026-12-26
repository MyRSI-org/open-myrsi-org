// The `[[` picker's rules. Pure: no I/O, no React. Pages come from the tree the reader already holds, which holds only pages they may read,
// ranked on the search ladder by the Wiki's own `rankPages` (wikiJumpModel), as Jump to ranks them, down to rung 2 only: the start of the title
// or of a word in it; a match inside a word is Jump to's, not the picker's. Every other kind comes from `wiki_link_targets`, read with each
// kind's own rule on the server; a page in that answer is never offered (the tree is the one source of pages). Create "…" inserts a red link:
// the words alone, which the server keeps as a red link (lib/db/wikiLinks.ts).
import type { WikiPage } from '../../../../types';
import { WIKI_LINK_KINDS, WIKI_LINK_LABEL_MAX, type WikiLinkKind } from '../../../../lib/wiki/linkNode';
import { PICKER_PAGE_RUNGS, pageAncestry, pagesById, rankPages } from '../wikiJumpModel';
import { WIKI_LINK_KIND_ICONS, WIKI_LINK_KIND_WORDS } from '../reader/wikiReaderModel';

/** Pages the picker lists for the typed words. */
export const PICKER_PAGES_MAX = 6;
/** Rows of each other kind the picker lists (the server sends up to 8). */
export const PICKER_KIND_ROWS = 3;
/** Typed words reach this length before the server is asked for the other kinds. */
export const PICKER_TARGETS_MIN = 2;
/** The words the server is asked with are cut to this (WIKI_PICKER_Q_MAX). */
export const PICKER_Q_MAX = 100;

/** The kinds `wiki_link_targets` answers: every kind but a page. */
export const PICKER_TARGET_KINDS: readonly WikiLinkKind[] = WIKI_LINK_KINDS.filter((k) => k !== 'page');

export interface WikiLinkTargetHit { id: string; title: string; meta: string | null }
export interface WikiLinkTargetsAnswer { targets: Partial<Record<WikiLinkKind, WikiLinkTargetHit[]>>; narrow: WikiLinkKind[] }

export type PickerRow =
    | { key: string; type: 'target'; kind: WikiLinkKind; id: string; title: string; meta: string; icon: string; notPage: boolean }
    | { key: string; type: 'create'; label: string; title: string; meta: string; icon: string };

/** The words a picker works with: one line, trimmed. */
export const pickerWords = (raw: string): string => raw.replace(/\s+/g, ' ').trim();

/** The tree's pages for these words, on the ladder to rung 2, each with where it sits. */
export function pageRows(pages: readonly WikiPage[], rawQuery: string): PickerRow[] {
    const q = pickerWords(rawQuery);
    const byId = pagesById(pages);
    return rankPages(pages, q, PICKER_PAGES_MAX, PICKER_PAGE_RUNGS).map(({ page }) => {
        const where = pageAncestry(page, byId);
        return {
            key: `page:${page.id}`, type: 'target', kind: 'page', id: page.id, title: page.title,
            meta: where ? `${where} · Page` : 'Page', icon: WIKI_LINK_KIND_ICONS.page, notPage: false,
        };
    });
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isHit = (v: unknown): v is WikiLinkTargetHit => isObj(v) && typeof v.id === 'string' && v.id !== '' && typeof v.title === 'string'
    && (v.meta === null || v.meta === undefined || typeof v.meta === 'string');

/**
 * The server's answer, or a throw: a picker never draws "nothing else" for an answer it could not read. Only the kinds the
 * server answers for are kept; a page in it is dropped (pages come from the tree alone).
 */
export function landTargets(body: unknown): WikiLinkTargetsAnswer {
    if (!isObj(body) || !isObj(body.wikiLinkTargets) || !Array.isArray(body.wikiLinkTargetsNarrow)) {
        throw new Error('the link targets read answered nothing it could use');
    }
    const targets: WikiLinkTargetsAnswer['targets'] = {};
    for (const kind of PICKER_TARGET_KINDS) {
        const rows = body.wikiLinkTargets[kind];
        if (Array.isArray(rows)) targets[kind] = rows.filter(isHit).map((h) => ({ id: h.id, title: h.title, meta: h.meta ?? null }));
    }
    const narrow = body.wikiLinkTargetsNarrow.filter((k): k is WikiLinkKind => PICKER_TARGET_KINDS.includes(k as WikiLinkKind));
    return { targets, narrow };
}

/** The other kinds' rows, in the kinds' order, PICKER_KIND_ROWS of each. */
export function targetRows(answer: WikiLinkTargetsAnswer): PickerRow[] {
    const out: PickerRow[] = [];
    for (const kind of PICKER_TARGET_KINDS) {
        for (const hit of (answer.targets[kind] ?? []).slice(0, PICKER_KIND_ROWS)) {
            const word = WIKI_LINK_KIND_WORDS[kind] ?? kind;
            out.push({
                key: `${kind}:${hit.id}`, type: 'target', kind, id: hit.id, title: hit.title,
                meta: hit.meta ? `${word} · ${hit.meta}` : word, icon: WIKI_LINK_KIND_ICONS[kind] ?? 'fa-link', notPage: true,
            });
        }
    }
    return out;
}

/**
 * Whether more of some kind may match than the picker lists: a kind that filled the server's eight (not in `narrow`), or
 * one the picker cut to its three. Never a claim that nothing else matches.
 */
export function moreMayMatch(answer: WikiLinkTargetsAnswer): boolean {
    return PICKER_TARGET_KINDS.some((kind) => {
        const shown = answer.targets[kind];
        if (!shown || shown.length === 0) return false;
        return !answer.narrow.includes(kind) || shown.length > PICKER_KIND_ROWS;
    });
}

/** Create "…" as a new page: offered for any words, it inserts those words as a red link. */
export function createRow(rawQuery: string): PickerRow | null {
    const label = Array.from(pickerWords(rawQuery)).slice(0, WIKI_LINK_LABEL_MAX).join('');
    if (!label) return null;
    return { key: 'create', type: 'create', label, title: `Create "${label}" as a new page`, meta: 'Inserts a red link, write it now or leave it', icon: 'fa-plus' };
}

/**
 * The node a row inserts. A target carries its kind and id, and its title as the words (shown in the editor, kept by
 * the server only should the target turn out to be one this writer may not link: then a page saves as a red link of
 * those words, any other kind as the words alone). Create carries the words alone: a red link. No nid: the server
 * gives every new node its own.
 */
export function linkAttrsFor(row: PickerRow): Record<string, string> {
    if (row.type === 'create') return { kind: 'page', label: row.label };
    return { kind: row.kind, id: row.id, label: row.title, title: row.title };
}
