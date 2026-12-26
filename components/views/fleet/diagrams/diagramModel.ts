import { DIAGRAM_KIND_WORDS, isDiagramKind, type DiagramCardView, type DiagramLibraryView, type DiagramView } from '../../../../lib/fleet/diagrams';

/**
 * What the diagram screens accept from the reads (api/query.ts `fleet_diagrams`, `fleet_diagram`) and the words they draw.
 * A body that is not the shape is refused whole (null: "Couldn't read"), never patched into an empty list; a count that is
 * not a number refuses its card, never a zero in its place.
 */
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

const isCard = (c: unknown): c is DiagramCardView => obj(c) && typeof c.id === 'string' && typeof c.name === 'string' && isDiagramKind(c.kind)
    && typeof c.isTemplate === 'boolean' && count(c.ships) && count(c.slots) && count(c.withheld)
    && (c.operation === undefined || (obj(c.operation) && typeof c.operation.id === 'string' && typeof c.operation.name === 'string'));

/** The library (`fleet_diagrams`): its block ok with cards and a cursor, or unavailable; the product templates as sent. */
export function landDiagramLibrary(raw: unknown): DiagramLibraryView | null {
    if (!obj(raw) || !obj(raw.diagrams) || typeof raw.diagrams.status !== 'string') return null;
    const d = raw.diagrams;
    if (d.status === 'ok' && (!Array.isArray(d.rows) || !d.rows.every(isCard) || !(d.next === null || typeof d.next === 'string'))) return null;
    if (raw.templates !== undefined && (!Array.isArray(raw.templates) || !raw.templates.every((t) => obj(t) && typeof t.key === 'string' && typeof t.name === 'string' && isDiagramKind(t.kind)))) return null;
    return raw as unknown as DiagramLibraryView;
}

/** One diagram (`fleet_diagram`): the head always, its layout a block of its own. */
export function landDiagram(raw: unknown): DiagramView | null {
    if (!obj(raw) || typeof raw.id !== 'string' || typeof raw.name !== 'string' || !isDiagramKind(raw.kind) || typeof raw.isTemplate !== 'boolean') return null;
    if (!obj(raw.layout) || typeof raw.layout.status !== 'string') return null;
    const l = raw.layout;
    if (l.status === 'ok' && (!Array.isArray(l.elements) || !Array.isArray(l.nodes) || !count(l.withheld))) return null;
    return raw as unknown as DiagramView;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** A card's kind word: "Formation", "Task", and "Template" before it for the org's own. */
export const cardKindWord = (c: Pick<DiagramCardView, 'kind' | 'isTemplate'>): string => (c.isTemplate ? `Template · ${DIAGRAM_KIND_WORDS[c.kind]}` : DIAGRAM_KIND_WORDS[c.kind]);

/**
 * A card's line (1m: "9 hulls · attached to a live op"): the hulls the reader may see, the empty slots, the hulls kept
 * private (counted, never named), and the operation only where the read names it. Nothing drawn: "Nothing on it yet".
 */
export function cardLine(c: Pick<DiagramCardView, 'ships' | 'slots' | 'withheld' | 'operation'>): string {
    const parts: string[] = [];
    if (c.ships > 0) parts.push(plural(c.ships, 'hull', 'hulls'));
    if (c.slots > 0) parts.push(plural(c.slots, 'empty slot', 'empty slots'));
    if (c.withheld > 0) parts.push(`${c.withheld.toLocaleString('en-GB')} kept private`);
    if (parts.length === 0) parts.push('Nothing on it yet');
    if (c.operation) parts.push(`attached to ${c.operation.name}`);
    return parts.join(' · ');
}

/**
 * The module header's fact for the library ("9 saved · 3 attached"): only when the whole library is on the one page
 * read; null otherwise.
 */
export function libraryMeta(rows: readonly DiagramCardView[] | null, complete: boolean): string | null {
    if (rows === null || !complete) return null;
    const attached = rows.filter((r) => r.operation).length;
    return attached > 0 ? `${rows.length.toLocaleString('en-GB')} saved · ${attached.toLocaleString('en-GB')} attached` : `${rows.length.toLocaleString('en-GB')} saved`;
}

/** Where a new diagram starts (create_diagram's `from`). */
export type DiagramStart = 'blank' | 'template' | 'operation';

/**
 * The words for what a copy left out (create_diagram and save_template's `leftOut`): an operation's ships with no model or
 * no size the catalogue knows; a diagram's hulls kept private (never copied as an empty slot of their size and role).
 * Null when nothing was.
 */
export function leftOutWords(leftOut: unknown, from: 'operation' | 'diagram'): string | null {
    if (!count(leftOut) || leftOut === 0) return null;
    if (from === 'operation') return `${plural(leftOut, 'ship was', 'ships were')} left out: no model, or no size the catalogue knows.`;
    return `${plural(leftOut, 'hull kept private was', 'hulls kept private were')} left out.`;
}

/** "Saved just now", "Saved 4 min ago", "Saved 3 hours ago", "Saved 2 days ago"; null when the time does not read. */
export function savedWords(updatedAt: string | null | undefined, nowMs: number): string | null {
    const at = typeof updatedAt === 'string' ? Date.parse(updatedAt) : NaN;
    if (!Number.isFinite(at)) return null;
    const mins = Math.max(0, Math.floor((nowMs - at) / 60_000));
    if (mins < 1) return 'Saved just now';
    if (mins < 60) return `Saved ${mins} min ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `Saved ${plural(hours, 'hour', 'hours')} ago`;
    const days = Math.floor(hours / 24);
    return `Saved ${plural(days, 'day', 'days')} ago`;
}

/** Archive's own words: for good, and an attached diagram's operation loses its ORBAT. */
export function archiveWords(d: { name: string; operation?: { name: string } }): { title: string; message: string } {
    return {
        title: `Archive ${d.name}?`,
        message: d.operation ? `It leaves the library for good, and ${d.operation.name} loses its ORBAT.` : 'It leaves the library for good.',
    };
}
