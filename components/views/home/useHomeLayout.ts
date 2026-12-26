import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import {
    effectiveHomeLayout,
    sameHomeLayout,
    type HomeLayout,
    type HomeWidgetKey,
    type HomeWidgetPlacement,
} from '../../../lib/homeLayout';
import { HOME_WIDGETS, HOME_WIDGET_LIST, widgetAvailability, type HomeWidgetSpec } from './widgetRegistry';

/**
 * The member home's arrangement session (module 01 "reordering, hiding and adding
 * widgets persists per member").
 *
 * The STORED layout is `currentUser.homeLayout` (self only — lib/db/userFilters.ts drops it for everyone else); `effective` is that or the
 * default. The page RENDERS `effective` filtered to the widgets the viewer can open (`widgetAvailability === 'ok'`): a stored key the viewer
 * cannot open stays in the stored array — it is a preference, not a permission, and it is never written back stripped. Arranging is a MODE: it
 * holds a DRAFT initialised from the layout on screen; move (up, down, or a drag dropped on another widget), hide and add edit the draft; DONE
 * commits it in ONE write when it differs — optimistic (the draft stays on screen until the user refresh lands), a refusal is a risk toast and
 * the page reverts to `effective`. Unmounting mid-arrange commits the draft the same way, so a member who arranges and clicks away does not
 * lose the work. Nothing is kept in localStorage: the server's row is the only memory.
 *
 * Design 1a has no size control: a widget's width is its registry spec's. The stored `size` is
 * kept in the shape for forward compatibility, ignored by the page, and written as `'S'` for a
 * new placement.
 */

export interface PlacedWidget extends HomeWidgetPlacement {
    spec: HomeWidgetSpec;
}

/** The tray's four groups: absence and permission are different sentences and never share one. */
export interface HomeTrayGroups {
    /** `ok` and placed — ON YOUR HOME. */
    shown: HomeWidgetSpec[];
    /** `ok` and absent — ADD. */
    available: HomeWidgetSpec[];
    /** `permission` — SOMEBODY ELSE HOLDS THESE; held by <who>. */
    held: HomeWidgetSpec[];
    /** `feature` — YOUR ORG HASN'T TURNED THESE ON. */
    off: HomeWidgetSpec[];
}

export interface HomeLayoutSession {
    arranging: boolean;
    /** A commit is in flight; the draft is still what is on screen. */
    saving: boolean;
    /** The layout the page renders from: the draft while arranging, the committed draft while it saves, else the stored one. */
    layout: HomeLayout;
    /** `layout.widgets` the viewer can open, in grid order, each with its registry spec. */
    placed: PlacedWidget[];
    tray: HomeTrayGroups;
    startArranging: () => void;
    doneArranging: () => void;
    moveUp: (key: HomeWidgetKey) => void;
    moveDown: (key: HomeWidgetKey) => void;
    /** A drop: `key` takes `target`'s place in the draft (`moveToPlaceOf`). */
    moveTo: (key: HomeWidgetKey, target: HomeWidgetKey) => void;
    hide: (key: HomeWidgetKey) => void;
    /** Appends the widget to the draft (1a: no size to pick — the placement is written as `'S'`). */
    add: (key: HomeWidgetKey) => void;
}

const cloneLayout = (layout: HomeLayout): HomeLayout => ({ v: 1, widgets: layout.widgets.map((w) => ({ key: w.key, size: w.size })) });

/**
 * Swap `key` with its nearest VISIBLE neighbour in the given direction. A placement the viewer
 * cannot see keeps its index — swapping with an invisible neighbour would move nothing on screen
 * and leave the member pressing a button that does nothing.
 */
function swapWithVisibleNeighbour(layout: HomeLayout, key: HomeWidgetKey, direction: -1 | 1, visible: (k: HomeWidgetKey) => boolean): HomeLayout {
    const widgets = layout.widgets;
    const from = widgets.findIndex((w) => w.key === key);
    if (from < 0) return layout;
    let to = from + direction;
    while (to >= 0 && to < widgets.length && !visible(widgets[to].key)) to += direction;
    if (to < 0 || to >= widgets.length) return layout;
    const next = widgets.slice();
    [next[from], next[to]] = [next[to], next[from]];
    return { v: 1, widgets: next };
}

/**
 * A drop: `key` takes `target`'s place, and the placements between them shift one place toward where it came from. So a
 * widget dropped on one after it lands just after that one, and dropped on one before it lands just before. A placement
 * the viewer cannot see keeps its order among the rest.
 */
export function moveToPlaceOf(layout: HomeLayout, key: HomeWidgetKey, target: HomeWidgetKey): HomeLayout {
    const widgets = layout.widgets;
    const from = widgets.findIndex((w) => w.key === key);
    const to = widgets.findIndex((w) => w.key === target);
    if (from < 0 || to < 0 || from === to) return layout;
    const next = widgets.slice();
    const [moving] = next.splice(from, 1);
    next.splice(to, 0, moving);
    return { v: 1, widgets: next };
}

export function useHomeLayout(): HomeLayoutSession {
    const { currentUser, updateHomeLayout } = useAuth();
    const { addToast } = useNotification();
    const gate = useViewGateContext();

    const stored = currentUser?.homeLayout;
    const effective = useMemo(() => effectiveHomeLayout(stored), [stored]);

    // The draft lives in state (it renders) AND in a ref (the unmount flush reads it after the
    // last render). Both are written together, only from the handlers below.
    const [draft, setDraftState] = useState<HomeLayout | null>(null);
    const draftRef = useRef<HomeLayout | null>(null);
    const setDraft = useCallback((next: HomeLayout | null) => {
        draftRef.current = next;
        setDraftState(next);
    }, []);

    // The committed draft, kept on screen until the write (and the user refresh it awaits) lands.
    const [optimistic, setOptimistic] = useState<HomeLayout | null>(null);
    const [saving, setSaving] = useState(false);

    const effectiveRef = useRef(effective);
    useEffect(() => { effectiveRef.current = effective; }, [effective]);
    const updateRef = useRef(updateHomeLayout);
    useEffect(() => { updateRef.current = updateHomeLayout; }, [updateHomeLayout]);
    const toastRef = useRef(addToast);
    useEffect(() => { toastRef.current = addToast; }, [addToast]);

    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const layout = draft ?? optimistic ?? effective;

    const availability = useCallback((key: HomeWidgetKey) => widgetAvailability(HOME_WIDGETS[key], gate), [gate]);
    const visible = useCallback((key: HomeWidgetKey) => availability(key) === 'ok', [availability]);

    const placed = useMemo<PlacedWidget[]>(
        () => layout.widgets.filter((w) => visible(w.key)).map((w) => ({ key: w.key, size: w.size, spec: HOME_WIDGETS[w.key] })),
        [layout, visible],
    );

    const tray = useMemo<HomeTrayGroups>(() => {
        const placedKeys = new Set(layout.widgets.map((w) => w.key));
        const groups: HomeTrayGroups = { shown: [], available: [], held: [], off: [] };
        for (const spec of HOME_WIDGET_LIST) {
            const a = availability(spec.key);
            if (a === 'feature') groups.off.push(spec);
            else if (a === 'permission') groups.held.push(spec);
            else if (placedKeys.has(spec.key)) groups.shown.push(spec);
            else groups.available.push(spec);
        }
        return groups;
    }, [layout, availability]);

    /** ONE write, only when the draft differs from what is stored; optimistic until the refresh lands. */
    const commit = useCallback((next: HomeLayout) => {
        if (sameHomeLayout(next, effectiveRef.current)) return;
        setOptimistic(next);
        setSaving(true);
        updateRef.current(next).then(() => {
            if (!mountedRef.current) return;
            setOptimistic(null);
            setSaving(false);
        }).catch((e: unknown) => {
            toastRef.current('Your arrangement was not saved', null, '', {
                variant: 'error',
                description: e instanceof Error ? e.message : 'The page is back to the last saved arrangement.',
            });
            if (!mountedRef.current) return;
            setOptimistic(null);
            setSaving(false);
        });
    }, []);

    const startArranging = useCallback(() => {
        if (draftRef.current) return;
        setDraft(cloneLayout(optimistic ?? effective));
    }, [effective, optimistic, setDraft]);

    const doneArranging = useCallback(() => {
        const d = draftRef.current;
        setDraft(null);
        if (d) commit(d);
    }, [commit, setDraft]);

    // Unmount while arranging: the draft is committed the same way (the write happens; a member
    // who arranged and clicked away keeps the work). The toast on a refusal still reaches the
    // notification context, which outlives this page.
    useEffect(() => () => {
        const d = draftRef.current;
        if (!d || sameHomeLayout(d, effectiveRef.current)) return;
        updateRef.current(d).catch((e: unknown) => {
            toastRef.current('Your arrangement was not saved', null, '', {
                variant: 'error',
                description: e instanceof Error ? e.message : 'The page is back to the last saved arrangement.',
            });
        });
    }, []);

    const edit = useCallback((fn: (d: HomeLayout) => HomeLayout) => {
        const d = draftRef.current;
        if (!d) return;
        setDraft(fn(d));
    }, [setDraft]);

    const moveUp = useCallback((key: HomeWidgetKey) => edit((d) => swapWithVisibleNeighbour(d, key, -1, visible)), [edit, visible]);
    const moveDown = useCallback((key: HomeWidgetKey) => edit((d) => swapWithVisibleNeighbour(d, key, 1, visible)), [edit, visible]);
    const moveTo = useCallback((key: HomeWidgetKey, target: HomeWidgetKey) => edit((d) => moveToPlaceOf(d, key, target)), [edit]);
    const hide = useCallback((key: HomeWidgetKey) => edit((d) => ({ v: 1, widgets: d.widgets.filter((w) => w.key !== key) })), [edit]);
    const add = useCallback((key: HomeWidgetKey) => edit((d) => (
        d.widgets.some((w) => w.key === key) ? d : { v: 1, widgets: [...d.widgets, { key, size: 'S' }] }
    )), [edit]);

    return {
        arranging: draft !== null,
        saving,
        layout,
        placed,
        tray,
        startArranging,
        doneArranging,
        moveUp,
        moveDown,
        moveTo,
        hide,
        add,
    };
}
