import React, { useMemo, useState } from 'react';
import type { HydratedServiceRequest, RequestAssessment } from '../../../../types';
import { useAuth } from '../../../../contexts/AuthContext';
import { MonoLabel } from '../../../shared/ui';
import StandingMark from '../../../shared/ui/surface/StandingMark';
import { STANDING_HUE } from '../../../shared/ui/surface/intelMeasure';
import { cx } from '../../../shared/ui/surface/cx';
import { useSeenNow } from '../../intel/collection/useEncounterSheet';
import { clientShownHandle } from '../requests/requestStyles';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';

/** The words the strip carries, worst first; Unknown says nothing about a client, so it is left off. */
type StripWord = Exclude<RequestAssessment, 'unknown'>;
const ORDER: readonly StripWord[] = ['hostile', 'caution', 'watch', 'not_checked', 'clear', 'trusted'];

/** The bar's hue per word: the StandingMark's own, and the quiet mute for a check that did not run. */
const BAR: Readonly<Record<string, string>> = { risk: 'bg-risk', caution: 'bg-caution', warn: 'bg-warn', info: 'bg-info', ok: 'bg-ok', dim: 'bg-dim' };
const barOf = (w: StripWord): string => (w === 'not_checked' ? 'bg-mute' : BAR[STANDING_HUE[w]] ?? 'bg-mute');

interface StripRow {
    key: string;
    handle: string;
    word: StripWord;
    /** The incident it is on (the first, newest-first as the column draws them) and how many more. */
    request: HydratedServiceRequest;
    more: number;
}

/** Rows drawn before "Show n more": the strip never scrolls inside itself (a row cut mid-way hides its SEEN NOW). */
export const STRIP_ROWS = 4;

const refOf = (id: string): string => `REF-${(id.split('-')[1] ?? id.slice(0, 8)).toUpperCase()}`;

/**
 * The strip's rows: the client on each open incident whose word the SERVER sent this viewer, one row per client, worst
 * first. No read of its own: a client the server sent no word for is not on it.
 */
function stripRows(requests: readonly HydratedServiceRequest[], viewerId: number | null | undefined): StripRow[] {
    const byClient = new Map<string, StripRow>();
    for (const r of requests) {
        const word = r.assessment;
        if (!word || word === 'unknown' || (viewerId != null && r.clientId === viewerId)) continue;
        const handle = clientShownHandle(r);
        if (!handle) continue;
        const key = handle.toLowerCase();
        const seen = byClient.get(key);
        if (seen) seen.more += 1;
        else byClient.set(key, { key, handle, word, request: r, more: 0 });
    }
    return [...byClient.values()].sort((a, b) => ORDER.indexOf(a.word) - ORDER.indexOf(b.word));
}

/**
 * The dispatch console's subject strip: the subjects relevant to what is live, the client on each open incident with the word
 * the server sent this viewer. Not a bounty board: no rewards, no claimants; the only act is SEEN NOW, which files the
 * encounter in one tap, hidden without `intel:create`. The first STRIP_ROWS rows are drawn and the rest wait behind "Show n
 * more": no inner scroll. Each row is Intelligence's word on a client: a block in a report's picture.
 */
export default function SubjectStrip({ requests }: { requests: readonly HydratedServiceRequest[] }) {
    const { currentUser, hasPermission } = useAuth();
    const seen = useSeenNow();
    const [all, setAll] = useState(false);
    const reads = hasPermission('intel:view');
    const rows = useMemo(() => (reads ? stripRows(requests, currentUser?.id) : []), [reads, requests, currentUser?.id]);
    if (rows.length === 0) return null;
    const hidden = all ? 0 : Math.max(rows.length - STRIP_ROWS, 0);
    const shown = hidden > 0 ? rows.slice(0, STRIP_ROWS) : rows;
    return (
        <section aria-label="Subject strip" className="shrink-0 border-b border-line-2 bg-panel" data-testid="subject-strip">
            <header className="flex h-10 items-center gap-2.5 border-b border-line-2 bg-chrome px-4">
                <i className="fa-solid fa-tower-broadcast text-[11px] text-accent" aria-hidden="true" />
                <MonoLabel as="h3" size="sm" tone="accent" className="min-w-0 flex-1 truncate">Subjects on live incidents</MonoLabel>
                <MonoLabel size="xs" tone="faint" className="tabular-nums">{rows.length}</MonoLabel>
            </header>
            <ul>
                {shown.map((s) => {
                    const why = `Client on incident ${refOf(s.request.id)}${s.more > 0 ? ` and ${s.more} more` : ''}`;
                    return (
                        <li key={s.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line-2 px-4 py-2.5 last:border-b-0" data-subject={s.key} {...CLASSIFIED_MARK}>
                            <span className={cx('h-6 w-[3px] flex-none rounded-full', barOf(s.word))} aria-hidden="true" />
                            <i className="fa-solid fa-user w-3 flex-none text-[11px] text-faint" aria-hidden="true" />
                            <span className="min-w-0 flex-[1_1_8rem] truncate font-mono text-[12px] font-medium text-ink">{s.handle}</span>
                            <StandingMark standing={s.word === 'not_checked' ? null : s.word} size="sm" className="flex-none" />
                            <span className="min-w-0 flex-[1_1_14rem] font-mono text-[10.5px] leading-[1.45] text-dim">{why}</span>
                            {seen.may && (
                                <button
                                    type="button"
                                    disabled={seen.pending.has(s.key)}
                                    aria-busy={seen.pending.has(s.key) || undefined}
                                    onClick={() => seen.file({
                                        handle: s.handle,
                                        kind: 'person',
                                        place: s.request.location ? { text: s.request.location } : null,
                                        requestId: s.request.id,
                                    })}
                                    className={cx(
                                        'flex flex-none items-center gap-1.5 rounded-md border px-2.5 py-1.5 max-md:min-h-11 disabled:opacity-60 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] transition-colors outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                                        s.word === 'hostile' ? 'border-risk/40 text-risk hover:bg-risk/10' : 'border-line-strong text-mute hover:border-risk hover:text-risk',
                                    )}
                                    aria-label={`Seen now: log an encounter with ${s.handle}`}
                                    data-testid="strip-seen-now"
                                >
                                    <i className="fa-solid fa-eye text-[9px]" aria-hidden="true" />
                                    Seen now
                                </button>
                            )}
                        </li>
                    );
                })}
            </ul>
            {rows.length > STRIP_ROWS && (
                <button
                    type="button"
                    onClick={() => setAll((v) => !v)}
                    aria-expanded={all}
                    className="flex w-full items-center justify-center gap-1.5 border-t border-line-2 px-4 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-mute transition-colors hover:text-ink max-md:min-h-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                    data-testid="strip-more"
                >
                    {all ? 'Show fewer' : `Show ${hidden} more`}
                </button>
            )}
        </section>
    );
}
