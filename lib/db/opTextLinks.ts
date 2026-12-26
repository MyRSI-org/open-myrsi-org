// `[[` in an operation's order and debrief.
//   - The order's three texts (`description`, the mission line; `situation`; `roe`) are ONE link source (`op_order`, the
//     operation's id); the debrief's text (`aar_summary`) is another (`debrief`). Their saves (create, operation:update,
//     operation:save_debrief) plan every text of the source with planTextLinks as the writer. An update and a debrief write
//     the walked texts WITH their rows (writeTextAndLinks, 052: one transaction, the operation and every page target this
//     org's); a create writes its rows after the insert (writeLinksFrom), the draft discarded whole if they fail. An
//     operation's delete (and a half-made draft's discard) clears both sources' rows.
//   - Every read that sends those texts to a reader (the list, getOperationById, the detail) replaces each with the
//     reader's projection (projectOperationTexts): the text as their editor round-trips it in its own field and its
//     segments in `textLinks`, never the stored tokens. A reader of another org (an accepted ally) reads every link withheld.
//   - Linked from's Operations (readOperationBacklinks): the operations whose order or debrief links a page, each only when
//     the reader reads it in full (the Operations module's verdict through the operation kind's gate); any other is never
//     sent and never counted.
import { clearLinksFrom, resolveRefs, wikiRefIdOf, wikiRefKey, writeLinksFrom, writeTextAndLinks, WikiTextMovedError, WIKI_BACKLINK_ROWS_MAX, WIKI_REFS_MAX, type WikiLinkLive, type WikiLinkRowWrite, type WikiTextWriteError } from './wikiLinks.js';
import { planTextLinks, projectTextsForReader, withheldSegmentsOf, OUTSIDER_TEXT_MODE, type WikiTextItem } from './wikiTextLinks.js';
import { cleanTextWords, editableTextOf } from '../wiki/textTokens.js';
import { stripHtmlWords } from '../textSanitize.js';
import { selectFrom, rowsOf, oneOf, type PgQuery } from './intel/reads/common.js';
import type { WikiViewerCtx } from './wikiGate.js';
import { log as baseLog } from '../log.js';
import type { HydratedOperation, OperationTextField, WikiOperationBacklink, WikiOperationBacklinks } from '../../types.js';

const log = baseLog.child({ module: 'db.opTextLinks' });

/** The order's texts, in the order the source's document holds them. */
export const OP_ORDER_TEXT_FIELDS = ['description', 'situation', 'roe'] as const;
export type OpOrderTextField = typeof OP_ORDER_TEXT_FIELDS[number];

/** A text holds (or held) a token: only then is the walk run and are the rows written (a text with none asks nothing). */
export const mayHoldLinks = (...texts: unknown[]): boolean => texts.some((t) => typeof t === 'string' && t.includes('[['));

/** The order's stored texts past their bound once the walk gave each token its nid (the field's own words). */
export const OP_ORDER_TEXT_MAX: Readonly<Partial<Record<OpOrderTextField, { max: number; words: string }>>> = Object.freeze({
    description: { max: 4000, words: 'The mission line is 4,000 characters at most.' },
    situation: { max: 4000, words: 'The situation is 4,000 characters at most.' },
    roe: { max: 4000, words: 'The rules of engagement are 4,000 characters at most.' },
});

/** The refusal of rules of engagement sent as anything but text or nothing. */
export const ROE_NOT_TEXT_WORDS = 'The rules of engagement must be text.';

/**
 * The rules of engagement as a save stores them (the create and operation:update): cleaned as the order's other texts
 * (#14, every token whole), nothing for an empty one, anything but text or nothing refused. Bounded on the text it stores
 * (OP_ORDER_TEXT_MAX, after the walk).
 */
export function normalizeRoe(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw new Error(ROE_NOT_TEXT_WORDS);
    const text = cleanOperationText(value);
    return text === '' ? null : text;
}

/** Was this the refusal of a text past its bound? The same text is refused again, whoever saves it. */
export const isOrderTextBoundRefusal = (err: unknown): boolean =>
    err instanceof Error && Object.values(OP_ORDER_TEXT_MAX).some((bound) => bound?.words === err.message);

/**
 * An order's or a debrief's text as a save cleans it (#14: HTML tags and control characters out, trimmed), on the words
 * between its `[[` tokens alone, each token kept whole, and never cut: a cut or a strip across a token would leave half of
 * it as words, read raw. The field is bounded on the text it stores (assertOrderTextBounds), since a reader's editor
 * carries each live link's title, which is not stored.
 */
export const cleanOperationText = (raw: unknown): string => (typeof raw === 'string' ? cleanTextWords(raw, stripHtmlWords).trim() : '');

/** The order's texts as they will be stored: one past its bound is refused in its field's words, never cut. */
export function assertOrderTextBounds(texts: Readonly<Record<string, unknown>>): void {
    for (const [field, bound] of Object.entries(OP_ORDER_TEXT_MAX)) {
        const t = texts[field];
        if (bound && typeof t === 'string' && t.length > bound.max) throw new Error(bound.words);
    }
}

/** The writer as the walk reads them: a member of the operation's own org, else nobody (a new link then saves as words). */
const writerIn = (organizationId: string, writer: (WikiViewerCtx & { organizationId?: string | null }) | null | undefined): WikiViewerCtx | null =>
    (writer && writer.organizationId === organizationId ? writer : null);

export interface OpOrderTextPlan { texts: Partial<Record<OpOrderTextField, string>>; rows: WikiLinkRowWrite[] }

/**
 * The order's save: `sent` holds only the texts this save writes (each already cleaned by its field's own rule), `stored`
 * every text as it is stored (empty on a create, `operationId` null). Returns the texts to write (the caller keeps its
 * own blank rule) and every row of the order; a stored text grown past its bound refuses in its field's words.
 */
export async function planOperationOrder(
    organizationId: string,
    writer: (WikiViewerCtx & { organizationId?: string | null }) | null | undefined,
    operationId: string | null,
    sent: Partial<Record<OpOrderTextField, string | null>>,
    stored: Partial<Record<OpOrderTextField, string | null>> = {},
): Promise<OpOrderTextPlan> {
    const plan = await planTextLinks(organizationId, writerIn(organizationId, writer), 'op_order', operationId,
        OP_ORDER_TEXT_FIELDS.map((f) => ({ stored: stored[f] ?? null, ...(f in sent ? { sent: sent[f] ?? null } : {}) })));
    const texts: Partial<Record<OpOrderTextField, string>> = {};
    OP_ORDER_TEXT_FIELDS.forEach((f, i) => {
        const t = plan.texts[i];
        if (t === undefined) return;
        const bound = OP_ORDER_TEXT_MAX[f];
        if (bound && t.length > bound.max) throw new Error(bound.words);
        texts[f] = t;
    });
    return { texts, rows: plan.rows };
}

/** The debrief's save: its one text (already cleaned), the stored one beside it. */
export async function planOperationDebrief(
    organizationId: string, writer: (WikiViewerCtx & { organizationId?: string | null }) | null | undefined, operationId: string, sent: string, stored: string | null,
): Promise<{ text: string; rows: WikiLinkRowWrite[] }> {
    const plan = await planTextLinks(organizationId, writerIn(organizationId, writer), 'debrief', operationId, [{ stored, sent }]);
    return { text: plan.texts[0] ?? '', rows: plan.rows };
}

/** A new operation's order rows, after its insert (createOperation discards the draft whole if this fails). */
export const writeOperationOrderLinks = (organizationId: string, operationId: string, rows: readonly WikiLinkRowWrite[]): Promise<void> =>
    writeLinksFrom(organizationId, 'op_order', operationId, rows);

/**
 * Takes the order's texts out of an operation update's row write, for writeOperationOrder to write with their rows: the
 * texts this save walked never go without their rows.
 */
export function takeOrderTexts(dbUpdates: Record<string, unknown>): Partial<Record<OpOrderTextField, string | null>> {
    const texts: Partial<Record<OpOrderTextField, string | null>> = {};
    for (const f of OP_ORDER_TEXT_FIELDS) {
        if (!(f in dbUpdates)) continue;
        const t = dbUpdates[f];
        texts[f] = typeof t === 'string' ? t : null;
        delete dbUpdates[f];
    }
    return texts;
}

type OrderTexts = Partial<Record<OpOrderTextField, string | null>>;

/**
 * The order's texts as an update stores them from its plan (`sent`, the texts it writes, cleaned): the mission line as
 * walked, the situation and the ROE as walked or nothing. One rule for the first write and a write planned again.
 */
export function orderTextsOfPlan(plan: OpOrderTextPlan, sent: OrderTexts): OrderTexts {
    const out: OrderTexts = {};
    for (const f of OP_ORDER_TEXT_FIELDS) {
        if (!(f in sent)) continue;
        const t = plan.texts[f];
        out[f] = t === undefined ? (sent[f] ?? null) : f === 'description' ? t : (t || null);
    }
    return out;
}

/** What an order's save walked: its writer, the texts it sent (cleaned), and the order's texts as it read them. */
export interface OpOrderSaveWalk {
    writer: (WikiViewerCtx & { organizationId?: string | null }) | null | undefined;
    sent: OrderTexts;
    stored: OrderTexts;
}

/** A save of the order meets another that landed first at most this many times before it is refused in words. */
const ORDER_WRITE_TRIES = 2;

/** The order as stored, read again for a save that met another (a failed read refuses as the move it follows). */
async function readOrderTexts(organizationId: string, operationId: string): Promise<OrderTexts> {
    try {
        const row = oneOf<Record<OpOrderTextField, string | null>>(await selectFrom('operations', 'description, situation, roe')
            .eq('id', operationId).eq('organization_id', organizationId).maybeSingle(), "the operation's order");
        if (row) return { description: row.description, situation: row.situation, roe: row.roe };
    } catch (err) {
        log.warn("the operation's order could not be read again after another save", { organizationId, err });
    }
    throw new WikiTextMovedError();
}

/**
 * An existing operation's walked order texts and the order's rows, as one (052). The rows are the whole order's, planned
 * from the texts `walk` read, so the texts this save does not write go to 052 as read: one changed since (another save of
 * the order landed in between, as the Plan tab's one-text saves can) refuses with nothing written, and the save reads the
 * order again and plans once more; a second such refusal is said in words (WIKI_TEXT_MOVED_WORDS). Without `walk` every
 * text of the order must be in `texts` (052 refuses otherwise).
 */
export async function writeOperationOrder(
    organizationId: string, operationId: string, texts: OrderTexts, rows: readonly WikiLinkRowWrite[],
    onError?: (error: WikiTextWriteError) => void,
    walk?: OpOrderSaveWalk,
): Promise<void> {
    let write = { texts, rows, stored: walk?.stored ?? {} };
    for (let attempt = 1; attempt <= ORDER_WRITE_TRIES; attempt += 1) {
        const expected: OrderTexts = {};
        if (walk) for (const f of OP_ORDER_TEXT_FIELDS) if (!(f in write.texts)) expected[f] = write.stored[f] ?? null;
        try {
            await writeTextAndLinks(organizationId, 'op_order', operationId, write.texts, write.rows, onError, expected);
            return;
        } catch (err) {
            if (!walk || !(err instanceof WikiTextMovedError) || attempt === ORDER_WRITE_TRIES) throw err;
        }
        const stored = await readOrderTexts(organizationId, operationId);
        const plan = await planOperationOrder(organizationId, walk.writer, operationId, walk.sent, stored);
        write = { texts: orderTextsOfPlan(plan, walk.sent), rows: plan.rows, stored };
    }
}

/** The debrief's text (null clears it) and its rows, as one (052). */
export const writeOperationDebrief = (organizationId: string, operationId: string, text: string | null, rows: readonly WikiLinkRowWrite[]): Promise<void> =>
    writeTextAndLinks(organizationId, 'debrief', operationId, { aar_summary: text }, rows);

/** An operation is gone: its order's and its debrief's rows go with it. */
export async function clearOperationLinks(organizationId: string, operationId: string): Promise<void> {
    if (!organizationId) throw new Error('clearOperationLinks: organizationId is required');
    await Promise.all([clearLinksFrom(organizationId, 'op_order', operationId), clearLinksFrom(organizationId, 'debrief', operationId)]);
}

// ── The reads ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Each text and the source it belongs to. */
const OP_TEXT_SOURCES: ReadonlyArray<[OperationTextField, 'op_order' | 'debrief']> = [
    ['description', 'op_order'], ['situation', 'op_order'], ['roe', 'op_order'], ['aarSummary', 'debrief'],
];

type OpTexts = Pick<HydratedOperation, 'id' | 'organizationId' | 'description' | 'situation' | 'roe' | 'aarSummary' | 'textLinks' | 'textLinksUnavailable'>;

const textOf = (op: OpTexts, f: OperationTextField): string | undefined => {
    const v = op[f];
    return typeof v === 'string' ? v : undefined;
};

/**
 * The reader's projection of every text of these operations (each a full projection the reader may read), in place:
 * a text holding a link becomes the text as the reader's editor round-trips it and its segments land in `textLinks`; a
 * text with none is left as it is. One batch for each host org; a reader of another org reads every link withheld. A
 * failed read withholds every link (`textLinksUnavailable`, logged), never the stored tokens; so does a text whose
 * source's rows the batch's ceiling cut (that operation alone), and a token with no row is withheld, never its characters.
 */
export async function projectOperationTexts(viewer: (WikiViewerCtx & { organizationId?: string | null }) | null | undefined, ops: readonly OpTexts[]): Promise<void> {
    const byOrg = new Map<string, OpTexts[]>();
    for (const op of ops) {
        if (!OP_TEXT_SOURCES.some(([f]) => (textOf(op, f) ?? '').includes('[['))) continue;
        const org = typeof op.organizationId === 'string' ? op.organizationId : '';
        byOrg.set(org, [...(byOrg.get(org) ?? []), op]);
    }
    for (const [org, group] of byOrg) {
        const items: Array<WikiTextItem & { op: OpTexts; field: OperationTextField }> = group.flatMap((op) => OP_TEXT_SOURCES
            .filter(([f]) => textOf(op, f) !== undefined)
            .map(([field, fromKind]) => ({ op, field, text: textOf(op, field), source: { fromKind, fromId: op.id } })));
        let segments: Array<ReturnType<typeof withheldSegmentsOf>>;
        let failed = false;
        // A text whose source's rows the batch's ceiling cut: every link withheld, and the operation says so.
        const cut = new Set<number>();
        try {
            if (!org) throw new Error('projectOperationTexts: an operation without its org');
            const mode = viewer && viewer.organizationId === org ? { kind: 'reader' as const } : OUTSIDER_TEXT_MODE;
            segments = await projectTextsForReader(org, viewer, items, mode, { onUnavailable: (i) => cut.add(i) });
        } catch (err) {
            log.warn('operation texts: the links could not be read; every link withheld', { organizationId: org || null, err });
            segments = items.map((it) => withheldSegmentsOf(it.text));
            failed = true;
        }
        items.forEach((it, n) => {
            const segs = segments[n];
            if (!segs) return;
            (it.op as Record<string, unknown>)[it.field] = editableTextOf(segs);
            it.op.textLinks = { ...(it.op.textLinks ?? {}), [it.field]: segs };
            if (failed || cut.has(n)) it.op.textLinksUnavailable = true;
        });
    }
}

/** Linked from's Operations shown with the page (the rest counted in `more`). */
export const WIKI_OPERATION_BACKLINKS_SHOWN = 20;
const LINK_ROWS_PAGE = 1000;

/**
 * The operations whose order or debrief holds a live link to this page, each only where this reader reads it in full
 * (resolveRefs' operation gate: operations:view, the module on, viewerCanSeeOperation with the host's manage bypass, a
 * draft and a PIN operation to their staff, deputies and roster); any other is dropped uncounted. By name, then id; 20
 * shown with `more` the readable rest of the rows read: at most WIKI_BACKLINK_ROWS_MAX link rows, every operation they
 * name resolved (WIKI_REFS_MAX a resolution), and `cut` when a further row was left unread (the list and `more` are then
 * at least these). Called behind the page's own read gate. A failure is Unavailable (logged), never an empty list.
 */
export async function readOperationBacklinks(organizationId: string, viewer: WikiViewerCtx | null | undefined, pageId: string): Promise<WikiOperationBacklinks> {
    if (!organizationId) throw new Error('readOperationBacklinks: organizationId is required');
    if (!viewer) return { state: 'ok', items: [], more: 0, cut: false };
    try {
        const sources = new Map<string, { order: boolean; debrief: boolean }>();
        let after: number | null = null;
        let read = 0;
        let cut = false;
        const linking = (): PgQuery => selectFrom('wiki_page_links', 'id, from_kind, from_id').eq('organization_id', organizationId)
            .in('from_kind', ['op_order', 'debrief']).eq('to_kind', 'page').eq('to_id', pageId).eq('removed', false);
        for (;;) {
            if (read >= WIKI_BACKLINK_ROWS_MAX) {
                // At the ceiling: cut only when a further row is there.
                cut = rowsOf<{ id: number }>(await linking().gt('id', after).order('id', { ascending: true }).limit(1), 'the operations linking the page').length > 0;
                break;
            }
            let q = linking();
            if (after !== null) q = q.gt('id', after);
            const page = rowsOf<{ id: number; from_kind: string; from_id: string }>(await q.order('id', { ascending: true }).limit(LINK_ROWS_PAGE), 'the operations linking the page');
            if (page.length === 0) break;
            read += page.length;
            for (const r of page) {
                const id = wikiRefIdOf('operation', r.from_id);
                if (!id) continue;
                const s = sources.get(id) ?? { order: false, debrief: false };
                if (r.from_kind === 'debrief') s.debrief = true; else s.order = true;
                sources.set(id, s);
            }
            after = page[page.length - 1].id;
        }
        if (sources.size === 0) return { state: 'ok', items: [], more: 0, cut };
        // Every operation the rows name, WIKI_REFS_MAX a resolution (one resolution reads no more), so `more` counts them all.
        const ids = [...sources.keys()];
        const live = new Map<string, WikiLinkLive>();
        for (let at = 0; at < ids.length; at += WIKI_REFS_MAX) {
            for (const [key, v] of await resolveRefs(organizationId, viewer, ids.slice(at, at + WIKI_REFS_MAX).map((id) => ({ kind: 'operation' as const, id })))) live.set(key, v);
        }
        const items: WikiOperationBacklink[] = [...sources].flatMap(([id, s]) => {
            const op = live.get(wikiRefKey('operation', id));
            return op ? [{ operationId: id, name: op.title, status: op.meta, order: s.order, debrief: s.debrief }] : [];
        }).sort((a, b) => a.name.localeCompare(b.name, 'en-GB') || (a.operationId < b.operationId ? -1 : a.operationId > b.operationId ? 1 : 0));
        return { state: 'ok', items: items.slice(0, WIKI_OPERATION_BACKLINKS_SHOWN), more: Math.max(0, items.length - WIKI_OPERATION_BACKLINKS_SHOWN), cut };
    } catch (err) {
        log.warn('wiki: the operations linking a page could not be read', { organizationId, err });
        return { state: 'unavailable' };
    }
}
