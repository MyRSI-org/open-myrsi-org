import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ActionButton, Chip, Freshness, MemberChip, MonoLabel, RowTable, StatStrip, StatusChip } from '../../shared/ui';
import type { Column, StatCell } from '../../shared/ui';
import { useFormatDate } from '../../../contexts/AuthContext';
import { EAM_RECIPIENT_CAP, eamClock } from '../../../lib/eam';
import type { EamDelivery, EamDeliveryRow, EamLogEntry, EamPerson } from '../../../types';
import { EamGoneError, fetchEamDelivery } from './eamReads';
import {
    DELIVERY_FOOTNOTE, DELIVERY_GONE, DELIVERY_WORD, grouped, logStatusWord, namedTail, netWord, transportLines, whyOf, wingTagWord,
} from './eamModel';
import { useDocumentVisible, useKeysetList } from './useKeysetList';

/** "Who didn't get it" is re-read every 10 seconds while the message is live and the tab is on screen. */
export const DELIVERY_POLL_MS = 10_000;

export interface EamDeliveryPanelProps {
    /** The message (its first send's id). */
    eamId: string;
    /** The log's row for it, when the caller has one: the header draws before the first read lands. */
    entry?: EamLogEntry | null;
    /** The heading, for a caller that moves focus here when the reader picks a message. */
    headingRef?: React.Ref<HTMLHeadingElement>;
    /**
     * Whether a person's chip opens their record. Inside the composer's dialog it does not: opening
     * it would change the view BEHIND the dialog, which stays on top (OPERATE › Broadcasts links them).
     */
    personLink?: 'record' | 'none';
    /** False drops the "Who didn't get it" eyebrow, where the frame around the panel already names it (Broadcasts › Now). */
    eyebrow?: boolean;
    /**
     * At most this many rows before "Show all", where the panel shares the page with more below it (Broadcasts › Now:
     * 8). Omitted, every not-reached row shows.
     */
    limit?: number;
    className?: string;
}

/**
 * A person on the panel: the kit chip when they have an account, plain text once it is gone, and plain text for an allied
 * guest, whose id is their negative guest key on the operation: no link, no peek.
 */
export function EamPersonName({ person, link = 'record' }: { person: EamPerson; link?: 'record' | 'none' }) {
    if (person.id === null || person.id < 0) return <span className="truncate text-ink-2">{person.name}</span>;
    return <MemberChip person={{ id: person.id, name: person.name }} density="inline" link={link} />;
}

const SKELETON_LINE = 'block h-3 rounded bg-well animate-pulse';

/**
 * "Who didn't get it": one message, the people it has not been acknowledged by, not reached
 * first. Read from `eam_delivery` (the server gates it on `admin:broadcast:eam` and refuses
 * Clients); nothing here is stored or shown anywhere else.
 *
 *   - four exact counts (the server's, never a page's), then the rows: states only, NO time on
 *     any row, the "why" in the transports' own words (lib/eam.ts EAM_REASONS).
 *   - "On a net?" only for a viewer the server says may read it; otherwise the column is absent,
 *     never empty.
 *   - Past one page, "Show more" reads the next keyset page.
 *   - re-read every 10 s ONLY while the message is live and the tab is visible, and never again once
 *     it ends; the kit's Freshness says "As of" the oldest read on screen;
 *   - loading, a failed read, a failed later read (the list stays, and says so), and everyone
 *     acknowledged are each their own state.
 */
export default function EamDeliveryPanel({ eamId, entry = null, headingRef, personLink = 'record', eyebrow = true, limit, className = '' }: EamDeliveryPanelProps) {
    const fmt = useFormatDate();
    const prefs = fmt.prefs;
    const headingId = useId();
    const list = useKeysetList<EamDelivery>(eamId, (cursor) => fetchEamDelivery(eamId, cursor), (page) => page.next);
    const visible = useDocumentVisible();
    const [expandedFor, setExpandedFor] = useState<string | null>(null);
    const expanded = expandedFor === eamId;

    const first = list.pages[0] ?? null;
    const last = list.pages[list.pages.length - 1] ?? null;
    const eam = first?.eam ?? (entry && entry.id === eamId ? entry : null);
    const live = first?.eam.live === true;

    // The poll: from the end of the last read, only while live and on screen. A message that ended
    // is never asked about again; a hidden tab asks again as soon as it is back (and due).
    const { reload, walkedAt } = list;
    useEffect(() => {
        if (!live || !visible || walkedAt === null) return undefined;
        const wait = Math.max(0, walkedAt + DELIVERY_POLL_MS - Date.now());
        const timer = window.setTimeout(reload, wait);
        return () => window.clearTimeout(timer);
    }, [live, visible, walkedAt, reload]);

    // One row per member across pages (a member who moved state between two pages is listed once).
    const rows = useMemo(() => {
        const seen = new Set<number>();
        const out: EamDeliveryRow[] = [];
        for (const page of list.pages) {
            for (const row of page.rows) {
                if (seen.has(row.userId)) continue;
                seen.add(row.userId);
                out.push(row);
            }
        }
        return out;
    }, [list.pages]);

    // "As of" the OLDEST read on screen: every row is at least that fresh, and no fresher claim is made.
    const asOf = useMemo(() => {
        let oldest: string | null = null;
        for (const page of list.pages) if (oldest === null || Date.parse(page.asOf) < Date.parse(oldest)) oldest = page.asOf;
        return oldest;
    }, [list.pages]);

    const next = last?.next ?? null;
    const complete = list.status === 'ready' && next === null;
    const counts = first?.counts ?? null;
    const netsReadable = first?.netsReadable === true;
    const notAcked = counts ? counts.not_reached + counts.delivered + counts.seen : 0;

    const loadedNotReached = rows.filter((r) => r.state === 'not_reached').length;
    const collapsible = counts !== null && counts.not_reached > 0 && loadedNotReached >= counts.not_reached && counts.delivered + counts.seen > 0;
    const collapsed = collapsible && !expanded;
    const unlimited = collapsed ? rows.filter((r) => r.state === 'not_reached') : rows;
    // Capped (a caller with more below the panel): the first `limit` rows, the rest behind the same Show all.
    const capped = limit !== undefined && !expanded && unlimited.length > limit;
    const shownRows = capped ? unlimited.slice(0, limit) : unlimited;
    const folded = collapsed || capped;

    const columns = useMemo<Column<EamDeliveryRow>[]>(() => {
        const cols: Column<EamDeliveryRow>[] = [
            { key: 'person', header: 'Still out there', width: 'minmax(0,1.3fr)', render: (r) => <EamPersonName person={{ id: r.userId, name: r.name }} link={personLink} /> },
            { key: 'state', header: 'State', width: '8.5rem', render: (r) => <StatusChip word={DELIVERY_WORD[r.state]} size="sm" /> },
        ];
        if (netsReadable) cols.push({ key: 'net', header: 'On a net?', width: '9rem', render: (r) => <span className="text-ink-2">{netWord(r)}</span> });
        cols.push({
            key: 'why',
            header: 'Why',
            width: 'minmax(0,2fr)',
            render: (r) => {
                const why = whyOf(r);
                return (
                    <span className="block whitespace-normal leading-snug line-clamp-2 text-ink-2" title={why}>
                        {/* On a phone the State column folds in here: name over state and why. */}
                        <span className="sm:hidden mr-1.5 inline-block align-middle"><StatusChip word={DELIVERY_WORD[r.state]} size="sm" /></span>
                        {why}
                    </span>
                );
            },
        });
        return cols;
    }, [netsReadable, personLink]);

    const cells: StatCell[] | null = counts && [
        { key: 'acknowledged', label: 'Acknowledged', value: grouped(counts.acknowledged), sub: 'Tapped it themselves', tone: counts.acknowledged > 0 ? 'ok' : 'ink' },
        { key: 'seen', label: 'Seen, not acknowledged', value: grouped(counts.seen), sub: 'App open and focused' },
        { key: 'delivered', label: 'Delivered only', value: grouped(counts.delivered), sub: 'No sign they saw it', tone: counts.delivered > 0 ? 'warn' : 'ink' },
        {
            key: 'not_reached',
            label: 'Not reached',
            // StatStrip's tones stop at risk; the EAM's not-reached word wears the alert token.
            value: <span className={counts.not_reached > 0 ? 'text-alert' : undefined}>{grouped(counts.not_reached)}</span>,
            sub: counts.not_reached > 0 ? 'Named below' : undefined,
        },
    ];

    const word = eam ? logStatusWord(eam) : null;
    // "EAM {HH:MM}" as every EAM sentence says it (lib/eam.ts eamClock): the band says the same.
    const sentAt = eam ? eamClock(eam.sentAt, prefs.timezone) : null;
    const transport = eam && list.status === 'ready' ? transportLines(eam, rows, complete) : [];

    // "Show all", "Show more" and their "Try again" go away once the list on screen is whole. Focus
    // that was on one of them goes to the table it opened rather than falling to <body> (the kit
    // RowTable's own tail does the same); focus the reader moved elsewhere meanwhile is theirs.
    const sectionRef = useRef<HTMLElement>(null);
    const tableFocusArmedRef = useRef(false);
    const footerShown = list.status === 'ready' && notAcked > 0 && (folded || next !== null || list.moreFailed);
    useEffect(() => {
        if (!tableFocusArmedRef.current || footerShown) return;
        tableFocusArmedRef.current = false;
        const active = document.activeElement;
        if (active === null || active === document.body) sectionRef.current?.querySelector<HTMLElement>('[role="region"]')?.focus();
    });
    const more = () => {
        tableFocusArmedRef.current = true;
        list.more();
    };

    const onShowAll = () => {
        tableFocusArmedRef.current = true;
        setExpandedFor(eamId);
        // Nothing hidden is on screen yet (a full page of not reached): the next page is what "all" needs.
        if (shownRows.length === rows.length && next !== null) list.more();
    };

    return (
        <section ref={sectionRef} aria-labelledby={headingId} className={`flex flex-col gap-3 min-w-0 ${className}`} data-testid="eam-delivery">
            <header className="flex flex-col gap-1.5 min-w-0">
                {eyebrow && <MonoLabel as="p" size="xs" tone="accent">Who didn&apos;t get it</MonoLabel>}
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
                    {word && <StatusChip word={word} dot live={word === 'Live'} size="sm" />}
                    <h2
                        id={headingId}
                        ref={headingRef}
                        tabIndex={-1}
                        className="min-w-0 text-[15px] font-semibold leading-snug text-ink rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                    >
                        {eam && sentAt ? `EAM ${sentAt} · ${eam.headline}` : 'Emergency message'}
                    </h2>
                </div>
                {eam && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-mute min-w-0">
                        <span className="inline-flex items-center gap-1.5 min-w-0">Sent by <EamPersonName person={eam.sender} link={personLink} /></span>
                        {wingTagWord(eam.reach) && <Chip size="sm" data-testid="eam-delivery-wing">{wingTagWord(eam.reach)}</Chip>}
                        {eam.stoodDown && (
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                                Stood down by <EamPersonName person={eam.stoodDown.by} link={personLink} /> at {eamClock(eam.stoodDown.at, prefs.timezone)}
                            </span>
                        )}
                        {asOf && list.status === 'ready' && (
                            <Freshness state="as-of" value={`${grouped(notAcked)} still out there`} at={asOf} prefs={prefs} compact />
                        )}
                    </div>
                )}
                {eam && eam.overCap > 0 && (
                    <p className="text-[12.5px] text-warn">
                        {`${grouped(eam.overCap)} more were over the ${grouped(EAM_RECIPIENT_CAP)}-person limit and didn't get it.`}
                    </p>
                )}
                {transport.length > 0 && (
                    <ul className="flex flex-col gap-0.5" data-testid="eam-transport-lines">
                        {transport.map((line) => (
                            <li key={line} className="flex items-baseline gap-1.5 text-[12.5px] text-warn">
                                <i className="fa-solid fa-triangle-exclamation text-[10.5px]" aria-hidden="true" />
                                <span>{line}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </header>

            {list.status === 'loading' && (
                <div aria-busy="true" aria-label="Loading who got it" className="flex flex-col gap-3">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-px rounded-xl border border-line bg-line overflow-hidden" aria-hidden="true">
                        {['a', 'b', 'c', 'd'].map((k) => (
                            <div key={k} className="bg-panel px-5 py-4 flex flex-col gap-2.5"><span className={`${SKELETON_LINE} w-2/3`} /><span className={`${SKELETON_LINE} w-1/3 h-5`} /></div>
                        ))}
                    </div>
                    <div className="rounded-[12px] border border-line bg-panel px-[18px] py-4 flex flex-col gap-3" aria-hidden="true">
                        <span className={`${SKELETON_LINE} w-1/2`} /><span className={`${SKELETON_LINE} w-2/3`} /><span className={`${SKELETON_LINE} w-3/5`} />
                    </div>
                </div>
            )}

            {list.status === 'error' && (list.failure instanceof EamGoneError ? (
                // The server's one 404: nothing to try again.
                <p role="alert" className="text-[12.5px] text-ink-2" data-testid="eam-delivery-gone">{DELIVERY_GONE}</p>
            ) : (
                <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-risk">
                    <span>Couldn&apos;t load who got it.</span>
                    <ActionButton variant="link" size="sm" onClick={list.retry}>Try again</ActionButton>
                </div>
            ))}

            {list.status === 'ready' && cells && (
                <>
                    {list.refreshFailed && (
                        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-warn">
                            <span>Couldn&apos;t load who got it.</span>
                            <ActionButton variant="link" size="sm" onClick={list.reload}>Try again</ActionButton>
                        </div>
                    )}
                    <StatStrip cells={cells} />
                    {notAcked === 0 ? (
                        <p className="rounded-[12px] border border-line bg-panel px-[18px] py-6 text-center text-[13px] text-ink-2" data-testid="eam-all-acknowledged">
                            Everyone has acknowledged.
                        </p>
                    ) : (
                        <>
                            <RowTable<EamDeliveryRow>
                                caption="Still out there"
                                columns={columns}
                                rows={shownRows}
                                rowKey={(r) => String(r.userId)}
                            />
                            {(folded || next !== null || list.moreFailed) && (
                                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-1">
                                    <p className="text-[12.5px] text-mute" aria-live="polite">
                                        {capped
                                            ? `${grouped(shownRows.length)} of ${grouped(notAcked)} shown.`
                                            : collapsed ? namedTail(counts ?? { not_reached: 0, delivered: 0, seen: 0 }) : list.moreFailed ? "Couldn't load who got it." : ''}
                                    </p>
                                    {folded ? (
                                        <ActionButton variant="link" size="sm" onClick={onShowAll}>
                                            {next === null ? `Show all ${grouped(notAcked)}` : 'Show more'}
                                        </ActionButton>
                                    ) : list.moreFailed ? (
                                        <ActionButton variant="link" size="sm" onClick={more}>Try again</ActionButton>
                                    ) : (
                                        <ActionButton variant="link" size="sm" onClick={more} loading={list.loadingMore}>Show more</ActionButton>
                                    )}
                                </div>
                            )}
                        </>
                    )}
                    <p className="text-[12px] text-dim">{DELIVERY_FOOTNOTE}</p>
                </>
            )}
        </section>
    );
}
