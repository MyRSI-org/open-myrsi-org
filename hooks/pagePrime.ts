import apiService from '../services/apiService';
import { createHandover } from '../lib/handover';
import type { ViewGateContext } from '../lib/navManifest';

/**
 * A module page's reads, started by the navigation call that opens it, beside its code, instead of after the code has come and
 * the page has mounted (as a press starts a record's read, hooks/personnelRecordPrime.ts). The page takes them as it mounts,
 * once, keyed on the viewer they were started for; each is the same read through the same server gate, only sent sooner.
 * Government and Finances so far (`PAGE_READS`).
 *
 * Started only by a navigation INTO the page from another view (never on a pointerdown, a hover or a focus), and only for the
 * reads that page's mount makes for this viewer: its gate and its module switch (the manifest's, `canOpenView`) and the page's
 * own test, so a navigation that completes sends nothing the page would not have sent. The one waste is a navigation given up
 * before the page draws (another page pressed first, or code that takes longer than the handover's 10 s, lib/handover.ts).
 *
 * Nothing is remembered. What is held is dropped, so the page reads for itself (as a record's press is), on a live signal of its
 * module, a stream that came back, an act of this tab's in the module's namespaces, another viewer, or another page primed: the
 * page never lands an answer older than a change it would otherwise have seen.
 */

/** The facts the page's own test reads, as the navigation names the place. */
export interface PagePlace {
    /** Government: the page and whether a record or form is open (only a bare Overview reads `gov_overview` as it mounts). */
    govOverview?: boolean;
}

interface PageReads {
    /** The page's own gate on its mount reads, over the manifest's gate for the view (the host's `mayOpen`). */
    reads: (viewer: PagePrimeHost, place: PagePlace) => readonly string[];
    /** The live events that change what these reads answer. */
    heard: (event: string) => boolean;
    /** This tab's acts that change them (the namespaces' writes). */
    acts: (action: string) => boolean;
}

/**
 * What each page reads as it mounts, for whom. Government (GovernmentView): the bundle for a viewer who may open Government (not a
 * Client: the case-only frame reads nothing), and the Overview's strict read when the page opens on the bare Overview. Finances
 * (FinancesView): the bundle and the position for a finance:view holder (a member without it opens on My money, which reads its own).
 */
export const PAGE_READS: Readonly<Record<string, PageReads>> = Object.freeze({
    government: {
        reads: (viewer, place) => (viewer.gate.isClient || !viewer.mayOpen('government') ? [] : place.govOverview ? ['government', 'gov_overview'] : ['government']),
        heard: (event) => event === 'government_update',
        acts: (action) => action.startsWith('gov:') || action.startsWith('government:'),
    },
    finances: {
        reads: (viewer) => (viewer.mayOpen('finances') && viewer.gate.hasPermission('finance:view') ? ['finances', 'finance_position'] : []),
        heard: (event) => event.startsWith('finances:') || event.startsWith('finance:'),
        acts: (action) => action.startsWith('finance:') || action.startsWith('finances:'),
    },
});

/** The window events that drop what is held (contexts/DataCoreContext.tsx): every live signal by name, and the stream back. */
const LIVE_SIGNAL_EVENT = 'app:live-signal';
const RECONNECTED_EVENT = 'app:realtime:reconnected';

export interface PagePrimeHost {
    selfId: number;
    gate: ViewGateContext;
    /** The manifest's gate and module switch for a view (`canOpenView` over `gate`, components/layout/RecordPrimeHost.tsx). */
    mayOpen: (view: string) => boolean;
}

let host: PagePrimeHost | null = null;
const primed = createHandover<{ viewer: number; reads: Map<string, Promise<unknown>> }>();
/** The view and the viewer of what is held (null: nothing). */
let held: { view: string; viewer: number } | null = null;

/**
 * The shell says who the viewer is and what they may open (null: signed out, nothing starts and nothing is taken). Another viewer
 * drops what is held; the same viewer's gate changing (a bundle landing) does not.
 */
export function setPagePrimeHost(next: PagePrimeHost | null): void {
    if (next !== null && held !== null && held.viewer !== next.selfId) primed.drop(held.view);
    host = next;
}

/**
 * A navigation from `from` into `view` (named by `place`): start the page's mount reads now, when it is a page listed here, the
 * viewer may open it, and it is not the page already on screen.
 */
export function primePageReads(from: string, view: string, place: PagePlace = {}): void {
    const page = Object.hasOwn(PAGE_READS, view) ? PAGE_READS[view] : null;
    const viewer = host;
    if (page === null || viewer === null || from === view || typeof window === 'undefined') return;
    const subsets = page.reads(viewer, place);
    if (subsets.length === 0) return;
    const reads = new Map<string, Promise<unknown>>();
    for (const subset of subsets) {
        const read = apiService.getStateSubset(subset);
        // Taken or not, a failure here is never an unhandled rejection: the taker lands it as its own error.
        read.catch(() => undefined);
        reads.set(subset, read);
    }
    const drop = () => primed.drop(view);
    const onSignal = (ev: Event) => {
        const name = (ev as CustomEvent<unknown>).detail;
        if (typeof name === 'string' && page.heard(name)) drop();
    };
    window.addEventListener(LIVE_SIGNAL_EVENT, onSignal);
    window.addEventListener(RECONNECTED_EVENT, drop);
    const unAct = apiService.onAct((action) => { if (page.acts(action)) drop(); });
    const mine = { view, viewer: viewer.selfId };
    primed.give(view, { viewer: viewer.selfId, reads }, () => {
        window.removeEventListener(LIVE_SIGNAL_EVENT, onSignal);
        window.removeEventListener(RECONNECTED_EVENT, drop);
        unAct();
        if (held === mine) held = null;
    });
    held = mine;
}

/**
 * The page's mount takes what its navigation started (once; null: nothing held for it). Only for the viewer it was started for:
 * another one's is dropped, and the page reads for itself.
 */
export function takePageReads(view: string, viewerId: number | null | undefined): ReadonlyMap<string, Promise<unknown>> | null {
    const taken = primed.take(view);
    if (taken === null || taken.viewer !== viewerId || taken.viewer !== host?.selfId) return null;
    return taken.reads;
}
