/**
 * What the navigation asks while the Marketplace is off for the viewer, and what the answers say. Pure, no React, no I/O; safe
 * for both programs. contexts/MarketplaceLiveWorkContext.tsx runs the asks; lib/navManifest.ts and lib/moduleNav.ts read the
 * facts.
 *
 * Each ask is a read the server keeps open while the switch is off (api/services.ts MARKETPLACE_LIVE_WORK_ACTIONS), on the permission
 * that read needs: the viewer's own contracts under way (`contracts { scope: mine, band: live }`, marketplace:contract), the org's
 * (`scope: org`, a member holding marketplace:sell_as_org, never a Client), and the desk's waiting reports (`report_desk { status:
 * waiting }`, marketplace:admin, never a Client), and the viewer's own reports. Nothing is asked while the Marketplace is on for the
 * viewer, or for a viewer without marketplace:view (the view's own gate).
 */

export type LiveWorkAsk =
    | { readonly kind: 'contracts'; readonly action: 'marketplace:contracts'; readonly payload: { scope: 'mine' | 'org'; band: 'live'; limit: 1; counts: false } }
    | { readonly kind: 'reports'; readonly action: 'marketplace:report_desk'; readonly payload: { status: 'waiting' } }
    | { readonly kind: 'my_reports'; readonly action: 'marketplace:my_reports'; readonly payload: Record<string, never> };

export interface LiveWorkViewer {
    /** The Marketplace is off for this viewer: the module, or a Client's client_visible switch. */
    readonly off: boolean;
    readonly isClient: boolean;
    readonly has: (perm: string) => boolean;
}

/** The reads to make, or none. */
export function liveWorkAsks(v: LiveWorkViewer): LiveWorkAsk[] {
    if (!v.off || !v.has('marketplace:view')) return [];
    const asks: LiveWorkAsk[] = [];
    // The row alone answers (contractsLive): `counts: false` spares the four exact counts a contracts page reads.
    if (v.has('marketplace:contract')) asks.push({ kind: 'contracts', action: 'marketplace:contracts', payload: { scope: 'mine', band: 'live', limit: 1, counts: false } });
    if (!v.isClient && v.has('marketplace:sell_as_org')) asks.push({ kind: 'contracts', action: 'marketplace:contracts', payload: { scope: 'org', band: 'live', limit: 1, counts: false } });
    if (!v.isClient && v.has('marketplace:admin')) asks.push({ kind: 'reports', action: 'marketplace:report_desk', payload: { status: 'waiting' } });
    asks.push({ kind: 'my_reports', action: 'marketplace:my_reports', payload: {} });
    return asks;
}

/** One answer: what it was asked for, and the read's answer or null when the read failed. */
export interface LiveWorkAnswer { readonly ask: LiveWorkAsk; readonly raw: unknown | null }

/** A contracts page holds live work: its exact live count above 0, or a row in the live band. Null when it cannot tell. */
function contractsLive(raw: unknown): boolean | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as { rows?: unknown; counts?: { state?: unknown; data?: { live?: unknown } } };
    if (!Array.isArray(r.rows)) return null;
    if (r.rows.length > 0) return true;
    if (r.counts?.state === 'ok' && typeof r.counts.data?.live === 'number') return r.counts.data.live > 0;
    return false;
}

/** The desk's waiting page holds a report. Null when it cannot tell. */
function reportsWaiting(raw: unknown): boolean | null {
    const r = raw as { reports?: unknown } | null;
    return r && Array.isArray(r.reports) ? r.reports.length > 0 : null;
}

/** The viewer has reports of their own (my_reports' first page holds one). Null when it cannot tell. */
function ownReports(raw: unknown): boolean | null {
    const r = raw as { reports?: unknown } | null;
    return r && Array.isArray(r.reports) ? r.reports.length > 0 : null;
}

/** What the reads say: each kind's answer, and whether a kind asked could not be told (`failed`). */
export interface LiveWorkFacts { liveContracts: boolean | null; waitingReports: boolean | null; myReports: boolean | null; failed: boolean }

/**
 * The facts the navigation reads. A kind is true when any of its answers holds work, false when every answer was read and
 * none does, and null (not known: nothing offered) when none holds work and one could not be read. Not asked: null.
 * `failed` says a kind was asked and is not known, so a viewer already on the Marketplace is held there (heldOnMarketplace).
 */
export function liveWorkFacts(answers: readonly LiveWorkAnswer[]): LiveWorkFacts {
    const fold = (kind: LiveWorkAsk['kind'], read: (raw: unknown) => boolean | null): boolean | null => {
        const mine = answers.filter((a) => a.ask.kind === kind);
        if (mine.length === 0) return null;
        const said = mine.map((a) => (a.raw === null ? null : read(a.raw)));
        if (said.some((s) => s === true)) return true;
        return said.every((s) => s === false) ? false : null;
    };
    const liveContracts = fold('contracts', contractsLive);
    const waitingReports = fold('reports', reportsWaiting);
    const myReports = fold('my_reports', ownReports);
    const asked = (kind: LiveWorkAsk['kind']) => answers.some((a) => a.ask.kind === kind);
    const failed = (asked('contracts') && liveContracts === null) || (asked('reports') && waitingReports === null) || (asked('my_reports') && myReports === null);
    return { liveContracts, waitingReports, myReports, failed };
}

/**
 * A viewer already on the Marketplace while it is off for them is held there, never sent home, while its live-work reads
 * are out (`reading`) or one could not be read (`failed`): the server may still keep their contract open. The shell says
 * which (a blank page while reading; Unavailable with Try again once a read failed). The one rule DashboardApp's guard,
 * the address boot and the shell read.
 */
export const heldOnMarketplace = (m: Partial<LiveWorkFacts> & { readonly reading?: boolean } | undefined): boolean => m?.reading === true || m?.failed === true;
