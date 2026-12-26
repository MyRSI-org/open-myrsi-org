import React, { useId, useMemo, useRef, useState } from 'react';
import { ActionButton, Chip, FilterBar, MonoLabel, OrgNotice, Panel, Pager, RowTable, usePagedRows, usePageSize, type Column } from '../../shared/ui';
import { audienceWord, noticeDateWords, noticeKind } from '../../../lib/orgNotices';
import type { FormatPrefs } from '../../../lib/time';
import type { Announcement } from '../../../types';

export interface PastNoticesProps {
    /** The notices that came down, the latest to come down first. */
    notices: readonly Announcement[];
    orgName: string;
    prefs?: FormatPrefs;
    now: number;
    onAgain: (notice: Announcement) => void;
    onDelete: (notice: Announcement) => void;
    /** The notices a write is out for: their Delete waits. */
    busy: ReadonlySet<string>;
    /** Set when the server's read of past notices was cut at this many: the header says it is the last N. */
    cutAt?: number | null;
}

/** What a search reads: the title, the words, who posted it, its kind and who it was for. */
const searchWords = (n: Announcement): Array<string | undefined> => [
    n.title, n.body, n.author, n.type, noticeKind(n.type).word,
    ...(Array.isArray(n.audience) ? n.audience.flatMap((a) => [a, audienceWord(a)]) : []),
];

/**
 * Broadcasts › What we've said › Past notices: every notice that came down, the latest first: its words, who posted
 * it and when it came down; opened, the rest of the card as members read it. Post again opens the composer with its
 * words for a new notice; Delete removes it for good after asking. The two are the same ghost buttons as the notices
 * up now. Below md, when it came down and who posted it are one line under the title, and an opened row shows only
 * the card (nothing twice). Paged with the kit Pager over the list the app already holds (the reader's 25 / 50 / 100,
 * remembered on the device). A search on the kit FilterBar finds a notice by its title, its words, who posted it, its
 * kind or who it was for.
 */
export default function PastNotices({ notices, orgName, prefs, now, onAgain, onDelete, busy, cutAt = null }: PastNoticesProps) {
    const headingId = useId();
    const headRef = useRef<HTMLHeadingElement>(null);
    const [size, setSize] = usePageSize('broadcasts-past-notices');
    const [search, setSearch] = useState('');
    const term = search.trim().toLowerCase();
    const shown = useMemo(() => (term
        ? notices.filter((n) => searchWords(n).some((v) => typeof v === 'string' && v.toLowerCase().includes(term)))
        : notices), [notices, term]);
    const paged = usePagedRows(shown, size, term);

    const columns = useMemo<Column<Announcement>[]>(() => {
        const downWords = (n: Announcement) => (n.expiryDate ? noticeDateWords(n.expiryDate, now, prefs) : '');
        return [
            {
                key: 'notice',
                header: 'Notice',
                width: 'minmax(0,1fr)',
                phone: true,
                render: (n) => {
                    const kind = noticeKind(n.type);
                    const down = downWords(n);
                    return (
                        <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="flex min-w-0 items-center gap-2">
                                {kind.tone && <Chip tone={kind.tone} size="sm" className="shrink-0">{kind.word}</Chip>}
                                <span className="min-w-0 font-semibold text-ink max-sm:line-clamp-2 max-sm:break-words sm:truncate" title={n.title}>{n.title}</span>
                            </span>
                            <span className="truncate text-[12px] text-mute md:hidden" data-testid="past-notice-phone-line">
                                {[down && `Came down ${down}`, n.author || orgName].filter(Boolean).join(' · ')}
                            </span>
                        </span>
                    );
                },
            },
            { key: 'by', header: 'Posted by', width: '11rem', hideBelow: 'md', inRegion: false, render: (n) => <span className="truncate text-ink-2">{n.author || orgName}</span> },
            {
                key: 'down',
                header: 'Came down',
                width: '8rem',
                hideBelow: 'md',
                inRegion: false,
                render: (n) => <span className="font-mono text-[12px] tabular-nums text-ink-2">{downWords(n)}</span>,
            },
            {
                key: 'actions',
                header: <span className="sr-only">Actions</span>,
                width: '13rem',
                align: 'end',
                phone: true,
                render: (n) => (
                    <span className="flex items-center justify-end gap-2">
                        <ActionButton
                            variant="ghost"
                            size="sm"
                            className="max-md:min-h-11"
                            aria-label={`Post again: ${n.title}`}
                            onClick={(e) => { e.stopPropagation(); onAgain(n); }}
                            icon={<i className="fa-solid fa-rotate-right text-[10px]" aria-hidden="true" />}
                        >
                            Post again
                        </ActionButton>
                        <ActionButton
                            variant="ghost"
                            size="sm"
                            className="max-md:min-h-11 max-md:min-w-11"
                            aria-label={`Delete ${n.title}`}
                            loading={busy.has(n.id)}
                            disabled={busy.has(n.id)}
                            onClick={(e) => { e.stopPropagation(); onDelete(n); }}
                            icon={<i className="fa-solid fa-trash-can text-[10px]" aria-hidden="true" />}
                        >
                            <span className="max-md:sr-only">Delete</span>
                        </ActionButton>
                    </span>
                ),
            },
        ];
    }, [orgName, now, prefs, onAgain, onDelete, busy]);

    return (
        <Panel as="section" padding="none" aria-labelledby={headingId} data-testid="past-notices" className="min-w-0">
            <div className="flex items-center justify-between gap-3 border-b border-line-2 px-[18px] py-3">
                <h3 id={headingId} ref={headRef} tabIndex={-1} className="rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                    <MonoLabel size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Past notices</MonoLabel>
                </h3>
                {cutAt !== null && cutAt > 0 && (
                    <span className="text-[12px] text-mute" data-testid="past-notices-cut">The last {cutAt.toLocaleString('en-GB')} to come down</span>
                )}
            </div>
            {notices.length > 0 && (
                <div className="border-b border-line-2 px-[18px] py-3">
                    <FilterBar
                        label="Filter past notices"
                        search={{ value: search, onChange: setSearch, placeholder: 'Title, words or who posted it', label: 'Search past notices' }}
                        count={{ shown: shown.length, total: notices.length, noun: 'notices', nounOne: 'notice', narrowedOnly: true }}
                        onClearAll={() => setSearch('')}
                    />
                </div>
            )}
            <RowTable<Announcement>
                caption="Past notices, the latest to come down first"
                frame="flush"
                columns={columns}
                rows={paged.rows}
                rowKey={(n) => n.id}
                renderExpanded={(n) => (
                    <div className="max-w-[720px] overflow-hidden rounded-[11px] border border-line-2 bg-panel" data-testid="past-notice-card">
                        <OrgNotice notice={n} orgName={orgName} prefs={prefs} now={now} head={false} />
                    </div>
                )}
                emptyState={term ? 'No past notice matches that.' : 'No notice has come down yet.'}
            />
            {shown.length > 0 && (
                <Pager docked
                    page={paged.page}
                    pages={paged.pages}
                    total={paged.total}
                    noun="notices"
                    nounOne="notice"
                    words="time"
                    onPage={paged.setPage}
                    size={size}
                    onSize={setSize}
                    focusRef={headRef}
                    label="Past notice pages"
                />
            )}
        </Panel>
    );
}
