// The relation a page of ONE record was DRAWN with, held while it is on screen, for a picture's filing (`frameDrawn`, beside
// `frameRecord`). The server reads the reporter's relation when the report is sent, but the page was drawn earlier: a unit page reads
// once, an operation's detail again only on a signal. A member moved out of a unit, or a deputy whose operation concluded, still has the
// page as it was. What is held here is that page's own read (an operation's viewer flags and the link targets it drew live, a unit
// page's access and `may.edit`, a wiki page's live targets, `reader` from an event's, a listing's and a course's page while its read is
// on screen), and the server uses it ONLY to narrow (lib/db/support/frameRelation.ts): a value from here can make triage stricter, never
// wider. A LINK FIELD open on screen (an operation's order or debrief box, the Wiki's editor) draws what no page held: its unsaved
// links, written by the titles the picker resolved for the reporter. While one is open, every value says links with no targets named, so
// the filing records no targets: an operation's picture is withheld on the record, a wiki page's or a hull's records nothing.
// Import-free but for a type.
import type { FrameDrawn, FrameRelationKind } from './screenReach.js';

// Every page on screen that holds a record, oldest first: two copies of one page each hold their own, and one closing leaves the
// other's in place. The newest still held is what the filing sends.
const held = new Map<string, FrameDrawn[]>();
const keyOf = (kind: FrameRelationKind, id: string | number): string => `${kind}:${String(id)}`;

/** Hold what this page drew for its record, over what was held; the release forgets this page's alone. */
export function holdDrawnRelation(kind: FrameRelationKind, id: string | number, drawn: FrameDrawn): () => void {
    const key = keyOf(kind, id);
    const value: FrameDrawn = {
        tie: drawn.tie, ...(drawn.owes === true ? { owes: true } : {}), ...(drawn.awards === true ? { awards: true } : {}),
        ...(drawn.links === true ? { links: true } : {}), ...(drawn.partner === true ? { partner: true } : {}),
        ...(drawn.restricted === true ? { restricted: true } : {}),
        ...(drawn.reads !== undefined ? { reads: [...new Set(drawn.reads)].sort() } : {}),
    };
    held.set(key, [...(held.get(key) ?? []), value]);
    return () => {
        const rest = (held.get(key) ?? []).filter((v) => v !== value);
        if (rest.length > 0) held.set(key, rest);
        else held.delete(key);
    };
}

// The link fields open on screen, each held while it is open (a dialog's while it is open, never while it is mounted shut).
const openLinkFields = new Set<symbol>();

/** Hold a link field open (the file comment); the release forgets this field's alone. */
export function holdOpenLinkField(): () => void {
    const field = Symbol('link field');
    openLinkFields.add(field);
    return () => { openLinkFields.delete(field); };
}

// The partner lists open on screen: allied orgs read through the reporter's own sight (Administer's invite, a hull's Lend
// it), each held while it names any. The filing then says `partner`, and triage asks for a reader of every org.
const openPartnerFields = new Set<symbol>();

/** Hold a partner list open (above); the release forgets this list's alone. */
export function holdPartnerField(): () => void {
    const field = Symbol('partner list');
    openPartnerFields.add(field);
    return () => { openPartnerFields.delete(field); };
}

/**
 * What the page drew for this record, or null when no page holds it. With a link field open, its links unjudged: the value
 * without its targets, and for an operation no page held, the weakest tie with links (a wiki page or a hull no page held
 * already records nothing). With a partner list open, `partner` too (an operation no page held, the weakest tie with it).
 */
export function drawnRelationOf(kind: FrameRelationKind | null, id: string | null): FrameDrawn | null {
    if (kind === null || id === null || id === '') return null;
    const list = held.get(keyOf(kind, id));
    let value: FrameDrawn | null = list && list.length > 0 ? list[list.length - 1] : null;
    if (openPartnerFields.size > 0) {
        if (value !== null) value = { ...value, partner: true };
        else if (kind === 'operation') value = { tie: 'none', partner: true };
    }
    if (openLinkFields.size === 0) return value;
    if (value === null) return kind === 'operation' ? { tie: 'none', links: true } : null;
    const unjudged: FrameDrawn = { ...value, links: true };
    delete unjudged.reads;
    return unjudged;
}

/**
 * The targets a projected text or body drew LIVE, as `kind:id` keys (a live link carries its id; a withheld, red or removed
 * one draws nothing of a target): an operation's `textLinks` segments, a wiki page's projected body, and any list of
 * `{ kind, id }` (Linked from's Operations).
 */
export function liveTargetsOf(...sources: unknown[]): string[] {
    const out = new Set<string>();
    const visit = (node: unknown): void => {
        if (Array.isArray(node)) { for (const n of node) visit(n); return; }
        if (typeof node !== 'object' || node === null) return;
        const o = node as Record<string, unknown>;
        if (o.type === 'wikilink' || o.type === 'wikireading') {
            const a = o.attrs as Record<string, unknown> | undefined;
            if (a && typeof a.kind === 'string' && typeof a.id === 'string' && a.id !== '') out.add(`${a.kind}:${a.id}`);
            return;
        }
        // Any other document node: its children alone (never another node's attributes).
        if (typeof o.type === 'string') { visit(o.content); return; }
        if ('link' in o) { visit([o.link]); return; }
        if (typeof o.kind === 'string' && typeof o.id === 'string' && o.id !== '') { out.add(`${o.kind}:${o.id}`); return; }
        for (const v of Object.values(o)) if (typeof v === 'object') visit(v);
    };
    for (const s of sources) visit(s);
    return [...out].sort();
}

/** An operation's viewer flags (the server's, types.ts OperationViewerFlags) as the tie the filing records. */
export function operationTieOf(flags: { staff?: boolean; deputy?: boolean; onRoster?: boolean } | null | undefined): string | null {
    if (!flags) return null;
    return flags.staff ? 'staff' : flags.deputy ? 'deputy' : flags.onRoster ? 'roster' : 'none';
}
