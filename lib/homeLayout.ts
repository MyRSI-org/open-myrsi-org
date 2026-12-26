/**
 * The member home's arrangement (module 01 "reordering, hiding and adding widgets persists
 * per member").
 *
 * ONE module, imported by the server (`lib/db/users.ts` validates a write through
 * `parseHomeLayout` and stores the CANONICAL object, never the client's blob) and by the client
 * (`components/views/home/*` renders from it). The layout is a member's preference about their
 * own page: it carries widget KEYS and SIZES and nothing else — never data, never a permission.
 *
 * Shape: { v: 1, widgets: [{ key, size }, …] } `widgets` is the grid order. A key absent from
 * the array is HIDDEN (the tray's "available to you"); a key the member may not see is skipped
 * at render time and never written back by the page (the stored preference is not a
 * permission). `null` (the column's default) means "the default arrangement" — nobody arrives
 * at an empty page (module 01 migration note): the default is the old dashboard's order,
 * roughly.
 */

export const HOME_WIDGET_KEYS = [
    'assigned_work',
    'on_duty_now',
    'operations',
    'open_queue',
    'intel',
    'recruitment',
    'marketplace',
    'government',
    'my_courses',
    'external_tools',
] as const;

export type HomeWidgetKey = typeof HOME_WIDGET_KEYS[number];

export type HomeWidgetSize = 'S' | 'M' | 'L';
export const HOME_WIDGET_SIZES: readonly HomeWidgetSize[] = ['S', 'M', 'L'];
export const WIDGET_SPAN: Record<HomeWidgetSize, 4 | 6 | 8> = { S: 4, M: 6, L: 8 };

export interface HomeWidgetPlacement {
    key: HomeWidgetKey;
    size: HomeWidgetSize;
}

export interface HomeLayout {
    v: 1;
    widgets: HomeWidgetPlacement[];
}

/** Every key at most once, so the array is bounded by the registry, not by the caller. */
export const HOME_LAYOUT_MAX_WIDGETS = HOME_WIDGET_KEYS.length;

/**
 * The arrangement a member with no stored layout sees — roughly what the v15 dashboard showed
 * (the feature tabs' order, the assigned-work and on-duty widgets the canvas puts first),
 * alternating wide and narrow so the 1a row packer fills every row (7/5 · 7/5 · 7/5 · 6/6 · 4/4/4). A
 * widget the member cannot see is skipped at render time; the default itself lists every key.
 */
export const DEFAULT_HOME_LAYOUT: HomeLayout = {
    v: 1,
    widgets: [
        { key: 'assigned_work', size: 'L' },
        { key: 'on_duty_now', size: 'S' },
        { key: 'operations', size: 'M' },
        { key: 'intel', size: 'S' },
        { key: 'open_queue', size: 'M' },
        { key: 'recruitment', size: 'S' },
        { key: 'marketplace', size: 'S' },
        { key: 'government', size: 'S' },
        { key: 'my_courses', size: 'S' },
        { key: 'external_tools', size: 'S' },
    ],
};

const KEY_SET: ReadonlySet<string> = new Set(HOME_WIDGET_KEYS);
const SIZE_SET: ReadonlySet<string> = new Set(HOME_WIDGET_SIZES);

export const isHomeWidgetKey = (k: unknown): k is HomeWidgetKey => typeof k === 'string' && KEY_SET.has(k);
export const isHomeWidgetSize = (s: unknown): s is HomeWidgetSize => typeof s === 'string' && SIZE_SET.has(s);

/**
 * Strict parse of a stored or submitted layout. Returns the CANONICAL object or `null` when the
 * input is not a layout at all (not an object, wrong version, `widgets` not an array). Inside a
 * valid envelope: a placement that is not an object, or whose key is unknown, is DROPPED (a
 * retired widget key must not invalidate the whole arrangement — forward compatibility); a
 * repeated key keeps its FIRST placement; an unknown size falls back to `S`. Nothing but `key`
 * and `size` survives the parse — the column never carries a third field.
 */
export function parseHomeLayout(input: unknown): HomeLayout | null {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const obj = input as Record<string, unknown>;
    if (obj.v !== 1) return null;
    if (!Array.isArray(obj.widgets)) return null;
    // Bound the work before the walk: a caller cannot make the server iterate a megabyte of
    // placements to find nine valid ones.
    if (obj.widgets.length > HOME_LAYOUT_MAX_WIDGETS * 4) return null;
    const seen = new Set<HomeWidgetKey>();
    const widgets: HomeWidgetPlacement[] = [];
    for (const raw of obj.widgets) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const key = (raw as Record<string, unknown>).key;
        if (!isHomeWidgetKey(key) || seen.has(key)) continue;
        const size = (raw as Record<string, unknown>).size;
        seen.add(key);
        widgets.push({ key, size: isHomeWidgetSize(size) ? size : 'S' });
    }
    return { v: 1, widgets };
}

/** The layout to render: the stored one, or the default when nothing (valid) is stored. */
export function effectiveHomeLayout(stored: unknown): HomeLayout {
    return parseHomeLayout(stored) ?? DEFAULT_HOME_LAYOUT;
}

export function sameHomeLayout(a: HomeLayout, b: HomeLayout): boolean {
    if (a.widgets.length !== b.widgets.length) return false;
    return a.widgets.every((w, i) => w.key === b.widgets[i].key && w.size === b.widgets[i].size);
}
