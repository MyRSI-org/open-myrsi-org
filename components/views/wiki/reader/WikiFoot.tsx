import React, { useCallback, useState } from 'react';
import type { WikiBacklink, WikiBacklinksView, WikiLessonBacklinks, WikiMarksView, WikiOperationBacklinks, WikiPage, WikiStaffNoteBacklinks, WikiStaleReason, WikiStaleReasonRow } from '../../../../types';
import { WIKI_MARK_NOTE_MAX, type WikiMarkKind, type WikiTemplate } from '../../../../lib/wiki/vocab';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import Pager from '../../../shared/ui/surface/Pager';
import { useCursorPages, type CursorPage } from '../../../shared/ui/surface/useCursorPages';
import {
    STALE_REASON_ORDER, STALE_REASON_WORDS, editedAgoWords, groupLinkedFrom, landLessonBacklinks, landOperationBacklinks, landStaffNoteBacklinks, operationBacklinkWhere, peopleWords,
    staffNoteBacklinkWhere, staleReasonsSummary, withheldBacklinkWords,
} from './wikiReaderModel';
import { academyCourseLink } from '../../../../lib/academyLinks';
import { formatAddress } from '../../../../lib/addressable';

/**
 * The page's foot. The two taps sit fixed to the foot of every page and follow the reader down; a tap again takes the
 * mark back; after Out of date one optional, skippable question with three answers ("Something specific is wrong…"
 * opens a note). Counts only, never who (no denominator, no names). Editors (wiki:edit_page; the server sends the
 * reasons to them alone) also see how many flagged it and why. Then Linked from, grouped by the reader's tree, with the
 * count in place of what they may not read, its Lessons (1q: the lessons linking here whose course the reader may read)
 * and its Operations (the operations whose order or debrief links here that the reader reads in full); then the
 * attribution, which names who started it and who last edited it.
 */

const HEAD = 'm-0 font-mono text-[9.5px] font-medium uppercase tracking-[0.14em] text-accent';
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const failWords = (e: unknown, lead: string) => `${lead}: ${e instanceof Error && e.message ? e.message : 'something went wrong'}`;

export interface WikiMarkActions {
    mark: (kind: WikiMarkKind, extra?: { reason?: WikiStaleReason; note?: string }) => Promise<WikiMarksView>;
    unmark: (kind: WikiMarkKind) => Promise<WikiMarksView>;
}

// ---- the two taps --------------------------------------------------------------------------------------------------

export interface WikiTapsProps {
    marks: WikiMarksView;
    onMarks: (m: WikiMarksView) => void;
    actions: WikiMarkActions;
    /** False on a lore page: no out-of-date machinery near it (1k). */
    staleTap: boolean;
}

export function WikiTaps({ marks, onMarks, actions, staleTap }: WikiTapsProps) {
    const [busy, setBusy] = useState<WikiMarkKind | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [sheet, setSheet] = useState<'closed' | 'reasons' | 'note'>('closed');
    const [note, setNote] = useState('');

    const run = useCallback(async (kind: WikiMarkKind, act: () => Promise<WikiMarksView>, after?: (m: WikiMarksView) => void) => {
        setBusy(kind);
        setError(null);
        try {
            const answer = await act();
            onMarks(answer);
            after?.(answer);
        } catch (e) {
            setError(failWords(e, "Couldn't save your mark"));
        } finally {
            setBusy(null);
        }
    }, [onMarks]);

    const toggle = (kind: WikiMarkKind) => {
        if (busy) return;
        const on = marks.myMarks[kind];
        void run(kind, () => (on ? actions.unmark(kind) : actions.mark(kind)), () => {
            if (kind === 'stale') { setSheet(on ? 'closed' : 'reasons'); setNote(''); }
        });
    };
    const answer = (reason: WikiStaleReason) => {
        if (reason === 'specific') { setSheet('note'); return; }
        void run('stale', () => actions.mark('stale', { reason }), () => setSheet('closed'));
    };
    const sendNote = () => {
        const words = note.trim();
        void run('stale', () => actions.mark('stale', words ? { reason: 'specific', note: words } : { reason: 'specific' }), () => { setSheet('closed'); setNote(''); });
    };

    // A tile per tap: its icon over its label over its count, centred; a tapped tile is tinted.
    const tap = (kind: WikiMarkKind, icon: string, label: string, sub: string) => {
        const on = marks.myMarks[kind];
        return (
            <button
                type="button"
                aria-pressed={on}
                data-wiki-tap={kind}
                onClick={() => toggle(kind)}
                className={`${FOCUS} flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[9px] border px-3 py-2.5 text-center transition-colors duration-150 ${on
                    ? 'border-accent-line bg-accent-soft text-ink'
                    : 'border-line bg-panel text-ink hover:border-line-strong'} ${busy === kind ? 'cursor-progress' : ''}`}
            >
                <i className={`fa-solid ${icon} text-[13px] ${on ? 'text-accent' : 'text-mute'}`} aria-hidden="true" />
                <span className="text-[13px] font-semibold">{label}</span>
                <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-mute">{sub}</span>
            </button>
        );
    };

    return (
        <div className="sticky bottom-0 z-10 border-t border-line bg-ground/95 backdrop-blur-sm px-4 py-2.5 pb-[max(0.625rem,var(--bar-inset-bottom))] md:px-6" data-wiki-taps="">
            {sheet !== 'closed' && staleTap && (
                <div role="group" aria-label="Why is it out of date?" className="mb-2.5 flex flex-col gap-2 rounded-[9px] border border-line bg-panel p-3" data-wiki-reasons="">
                    <p className="m-0 text-[12.5px] font-semibold text-ink">Why is it out of date?</p>
                    {sheet === 'reasons' ? (
                        // The three answers stack as full-width rows (1h); Skip sits quietly under them.
                        <div className="flex flex-col gap-1.5">
                            {STALE_REASON_ORDER.map((r) => (
                                <button key={r} type="button" onClick={() => answer(r)} className={`${FOCUS} flex min-h-10 w-full items-center rounded-md border border-line bg-well px-3.5 text-left text-[12.5px] text-ink-2 transition-colors duration-150 hover:border-accent-line hover:bg-accent-soft hover:text-ink max-md:min-h-11`}>
                                    {STALE_REASON_WORDS[r]}
                                </button>
                            ))}
                            <button type="button" onClick={() => setSheet('closed')} className={`${FOCUS} min-h-9 self-start rounded-md px-1 text-[12px] text-mute hover:text-ink max-md:min-h-11`}>Skip</button>
                        </div>
                    ) : (
                        <div className="flex flex-col gap-2">
                            <textarea
                                value={note}
                                onChange={(e) => setNote(e.target.value.slice(0, WIKI_MARK_NOTE_MAX))}
                                maxLength={WIKI_MARK_NOTE_MAX}
                                rows={2}
                                aria-label="What is wrong"
                                className={`${FOCUS} w-full resize-y rounded-md border border-line bg-well px-2.5 py-2 text-[12.5px] text-ink placeholder:text-mute`}
                                placeholder="What is wrong"
                            />
                            <div className="flex items-center gap-2">
                                <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === 'stale'} onClick={sendNote}>Send</ActionButton>
                                <button type="button" onClick={() => setSheet('closed')} className={`${FOCUS} min-h-9 max-md:min-h-11 rounded-md px-3 text-[12px] text-mute hover:text-ink`}>Skip</button>
                                <span className="ml-auto text-[11px] text-faint">{WIKI_MARK_NOTE_MAX - note.length} left</span>
                            </div>
                        </div>
                    )}
                </div>
            )}
            {error && <p role="alert" className="m-0 mb-2 text-[12px] text-risk">{error}</p>}
            <div className="flex gap-2">
                {tap('helped', 'fa-thumbs-up', 'This helped', peopleWords(marks.helpedCount))}
                {staleTap && tap('stale', 'fa-clock-rotate-left', 'Out of date', marks.myMarks.stale || marks.staleCount > 0 ? peopleWords(marks.staleCount) : 'Tap to flag')}
            </div>
        </div>
    );
}

// ---- what editors are told -----------------------------------------------------------------------------------------

export function EditorReasons({ staleCount, rows, classified, onMarkChecked, busy, error }: {
    staleCount: number; rows: readonly WikiStaleReasonRow[]; classified: boolean;
    onMarkChecked?: () => void; busy?: boolean; error?: string | null;
}) {
    const { reasons, notes } = staleReasonsSummary(rows);
    return (
        <section aria-labelledby="wiki-flagged-head" className="flex flex-col gap-2.5 rounded-[10px] border border-warn/40 bg-warn/7 px-4 py-3" data-wiki-editor-reasons="">
            {/* The head names the state it reports (warn), as the kit's card-header rule allows. */}
            <h2 id="wiki-flagged-head" className="m-0 font-mono text-[9.5px] font-medium uppercase tracking-[0.14em] text-warn">Out of date</h2>
            <p className="m-0 text-[13px] text-ink"><b className="font-semibold">{peopleWords(staleCount)}</b> flagged it out of date</p>
            {reasons.length > 0 && (
                <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12.5px] text-ink-2">
                    {reasons.map((r) => <li key={r.reason}>{STALE_REASON_WORDS[r.reason].replace('…', '')} <span className="font-mono text-[10.5px] text-mute">· {r.count}</span></li>)}
                </ul>
            )}
            {notes.length > 0 && (
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                    {notes.map((n) => (
                        <li key={n.key}><q {...(classified ? { 'data-capture': 'classified' } : {})} className="text-[12.5px] italic leading-relaxed text-ink-2">{n.text}</q></li>
                    ))}
                </ul>
            )}
            {onMarkChecked && (
                <div className="flex flex-wrap items-center gap-2">
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy} icon={<i className="fa-solid fa-check" aria-hidden="true" />} onClick={onMarkChecked}>Mark as checked</ActionButton>
                    {error && <span role="alert" className="text-[12px] text-risk">{error}</span>}
                </div>
            )}
        </section>
    );
}

// ---- Linked from ---------------------------------------------------------------------------------------------------

const SHOWN = 3;
const plainClick = (e: React.MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/**
 * Linked from's Lessons: each lesson linking here whose course the reader may read (the server's catalogue rule; any other
 * lesson is never sent), by course, opening the course; "Required reading" where it is a card; Unavailable in words when
 * the server could not read them. Nothing is drawn when no lesson links here.
 */
function LinkedLessons({ lessons, openCourse }: { lessons: WikiLessonBacklinks; openCourse?: (id: string) => void }) {
    if (lessons.state === 'ok' && lessons.items.length === 0) return null;
    return (
        <div className="flex flex-col gap-1" data-wiki-linked-lessons={lessons.state}>
            {/* A group label inside the card, under its accent header: quiet by the card-header rule. */}
            <p className="m-0 font-mono text-[9px] uppercase tracking-[0.12em] text-dim">Lessons</p>
            {lessons.state === 'unavailable' ? (
                <p className="m-0 text-[12px] text-mute">Unavailable</p>
            ) : (
                <>
                    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12.5px]">
                        {lessons.items.map((l) => (
                            // One run of text, not flex items: the tag is glued to the course's last word (no space between
                            // them, and none inside it), so a narrow width never leaves it alone over the next lesson.
                            <li key={l.lessonId} className="leading-snug">
                                <a
                                    href={academyCourseLink(l.courseId)}
                                    onClick={(e) => { if (openCourse && plainClick(e)) { e.preventDefault(); openCourse(l.courseId); } }}
                                    className={`${FOCUS} text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink`}
                                >
                                    {l.title}
                                </a>{' '}
                                <span className="text-dim">in {l.courseTitle}</span>{l.required && <span className="ml-1.5 whitespace-nowrap font-mono text-[9px] uppercase tracking-[0.1em] text-accent">Required reading</span>}
                            </li>
                        ))}
                    </ul>
                    {lessons.more > 0 && <p className="m-0 text-[12px] text-mute">and {lessons.more.toLocaleString('en-GB')} more</p>}
                </>
            )}
        </div>
    );
}

/**
 * Linked from's Operations: each operation whose order or debrief links here that the reader reads in full (the
 * Operations module's own verdict, on the server; any other is never sent), where it links, opening the operation;
 * Unavailable in words when the server could not read them. Nothing is drawn when none links here.
 */
function LinkedOperations({ operations, openOperation }: { operations: WikiOperationBacklinks; openOperation?: (id: string) => void }) {
    if (operations.state === 'ok' && operations.items.length === 0 && !operations.cut) return null;
    return (
        <div className="flex flex-col gap-1" data-wiki-linked-operations={operations.state}>
            <p className="m-0 font-mono text-[9px] uppercase tracking-[0.12em] text-dim">Operations</p>
            {operations.state === 'unavailable' ? (
                <p className="m-0 text-[12px] text-mute">Unavailable</p>
            ) : (
                <>
                    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12.5px]">
                        {operations.items.map((o) => (
                            <li key={o.operationId} className="leading-snug">
                                <a
                                    href={formatAddress('/', { entity: { kind: 'operation', id: o.operationId } })}
                                    onClick={(e) => { if (openOperation && plainClick(e)) { e.preventDefault(); openOperation(o.operationId); } }}
                                    className={`${FOCUS} text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink`}
                                >
                                    {o.name}
                                </a>{' '}
                                <span className="text-dim">{operationBacklinkWhere(o)}</span>
                            </li>
                        ))}
                    </ul>
                    {operations.more > 0 && <p className="m-0 text-[12px] text-mute">and {operations.more.toLocaleString('en-GB')} more</p>}
                    {operations.cut && <p className="m-0 text-[12px] text-mute" data-wiki-linked-cut="">Couldn&apos;t read every operation linking here.</p>}
                </>
            )}
        </div>
    );
}

/**
 * Linked from's Staff notes: each member whose admin notes or personnel notes link here, each note only where the reader
 * could read it (the server's note rule; any other is never sent), which note, the member through MemberChip (their
 * record, where the notes are); Unavailable in words when the server could not read them. Nothing is drawn when none.
 */
function LinkedStaffNotes({ notes }: { notes: WikiStaffNoteBacklinks }) {
    if (notes.state === 'ok' && notes.items.length === 0 && !notes.cut) return null;
    return (
        <div className="flex flex-col gap-1" data-wiki-linked-staff-notes={notes.state}>
            <p className="m-0 font-mono text-[9px] uppercase tracking-[0.12em] text-dim">Staff notes</p>
            {notes.state === 'unavailable' ? (
                <p className="m-0 text-[12px] text-mute">Unavailable</p>
            ) : (
                <>
                    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12.5px]">
                        {notes.items.map((m) => (
                            <li key={m.memberId} className="leading-snug">
                                <MemberChip person={{ id: m.memberId, name: m.name }} density="inline" />{' '}
                                <span className="text-dim">{staffNoteBacklinkWhere(m)}</span>
                            </li>
                        ))}
                    </ul>
                    {notes.more > 0 && <p className="m-0 text-[12px] text-mute">and {notes.more.toLocaleString('en-GB')} more</p>}
                    {notes.cut && <p className="m-0 text-[12px] text-mute" data-wiki-linked-cut="">Couldn&apos;t read every staff note linking here.</p>}
                </>
            )}
        </div>
    );
}

export function LinkedFrom({ view, pages, openPage, loadAfter, lessons: rawLessons, openCourse, operations: rawOperations, openOperation, staffNotes: rawStaffNotes }: {
    view: WikiBacklinksView | undefined;
    pages: readonly WikiPage[];
    openPage?: (id: string) => void;
    loadAfter?: (after: string) => Promise<WikiBacklinksView | null>;
    /** The page read's `linkedFromLessons`. */
    lessons?: unknown;
    openCourse?: (id: string) => void;
    /** The page read's `linkedFromOperations`. */
    operations?: unknown;
    openOperation?: (id: string) => void;
    /** The page read's `linkedFromStaffNotes`. */
    staffNotes?: unknown;
}) {
    const [open, setOpen] = useState(false);
    const lessons = landLessonBacklinks(rawLessons);
    const operations = landOperationBacklinks(rawOperations);
    const staffNotes = landStaffNoteBacklinks(rawStaffNotes);
    const othersShown = (lessons?.state === 'ok' && lessons.items.length > 0) || (operations?.state === 'ok' && operations.items.length > 0)
        || (staffNotes?.state === 'ok' && staffNotes.items.length > 0);
    if (!view) {
        return (
            <section aria-label="Linked from" className="flex flex-col gap-1.5" data-wiki-linked-from="">
                <h2 className={HEAD}>Linked from</h2>
                <p className="m-0 text-[12px] text-mute">Unavailable</p>
                {lessons && <LinkedLessons lessons={lessons} openCourse={openCourse} />}
                {operations && <LinkedOperations operations={operations} openOperation={openOperation} />}
                {staffNotes && <LinkedStaffNotes notes={staffNotes} />}
            </section>
        );
    }
    const name = (b: WikiBacklink) => (openPage
        ? <button type="button" className={`${FOCUS} text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink`} onClick={() => openPage(b.id)}>{b.title}</button>
        : <span className="text-ink-2">{b.title}</span>);
    const rest = view.items.length - SHOWN;
    return (
        <section aria-label="Linked from" className="flex flex-col gap-1.5" data-wiki-linked-from="">
            <h2 className={HEAD}>Linked from</h2>
            {view.items.length === 0 && view.withheld === 0 && !othersShown && <p className="m-0 text-[12px] text-mute">No page links here</p>}
            {view.items.length > 0 && !open && (
                <p className="m-0 text-[12px] leading-[1.6] text-mute">
                    {view.items.slice(0, SHOWN).map((b, i) => (
                        <React.Fragment key={b.id}>{i > 0 && ', '}{name(b)}</React.Fragment>
                    ))}
                    {(rest > 0 || view.next) && (
                        <>
                            {' and '}
                            <button type="button" className={`${FOCUS} text-accent hover:underline`} onClick={() => setOpen(true)} aria-expanded={false}>
                                {view.next ? 'more' : `${rest} more`}
                            </button>
                        </>
                    )}
                </p>
            )}
            {open && <LinkedFromList first={view} pages={pages} name={name} loadAfter={loadAfter} />}
            {view.withheld > 0 && (
                <p className="m-0 flex items-center gap-1.5 text-[12px] text-dim" data-wiki-withheld-row="">
                    <i className="fa-solid fa-lock text-[9px]" aria-hidden="true" />{withheldBacklinkWords(view.withheld)}
                </p>
            )}
            {lessons && <LinkedLessons lessons={lessons} openCourse={openCourse} />}
            {operations && <LinkedOperations operations={operations} openOperation={openOperation} />}
            {staffNotes && <LinkedStaffNotes notes={staffNotes} />}
        </section>
    );
}

function LinkedFromList({ first, pages, name, loadAfter }: {
    first: WikiBacklinksView; pages: readonly WikiPage[];
    name: (b: WikiBacklink) => React.ReactNode;
    loadAfter?: (after: string) => Promise<WikiBacklinksView | null>;
}) {
    const load = useCallback(async (cursor: string | null): Promise<CursorPage<WikiBacklink, string>> => {
        if (cursor === null || !loadAfter) return { rows: first.items, next: loadAfter ? first.next : null };
        const v = await loadAfter(cursor);
        if (!v) throw new Error('gone');
        return { rows: v.items, next: v.next };
    }, [first, loadAfter]);
    const paged = useCursorPages(load, first);
    const groups = groupLinkedFrom([...paged.rows], pages);
    return (
        <div className="flex flex-col gap-2" data-wiki-linked-list="">
            {paged.status === 'error' && <p role="alert" className="m-0 text-[12px] text-risk">{"Couldn't read more of the pages linking here."}</p>}
            {groups.map((g) => (
                <div key={g.key || 'elsewhere'} className="flex flex-col gap-1">
                    {/* A group label inside the card, under its accent header: quiet by the card-header rule. */}
                    <p className="m-0 font-mono text-[9px] uppercase tracking-[0.12em] text-dim">{g.label}</p>
                    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12.5px]">
                        {g.items.map((b) => <li key={b.id}>{name(b)}</li>)}
                    </ul>
                </div>
            ))}
            {(paged.hasOlder || paged.hasNewer) && (
                <Pager page={paged.page} pages={null} hasNext={paged.hasOlder} noun="pages" nounOne="page" onPage={(p) => (p > paged.page ? paged.older() : paged.newer())} busy={paged.status === 'loading'} label="Linked from pages" />
            )}
        </div>
    );
}

// ---- attribution ---------------------------------------------------------------------------------------------------

export function Attribution({ template, startedById, lastEditorId, updatedAt, contributorCount, date, now }: {
    template: WikiTemplate; startedById: number | null | undefined; lastEditorId: number | null | undefined; updatedAt: string | null;
    contributorCount: number; date: (iso: string) => string; now: number;
}) {
    const who = (id: number | null | undefined) => (id == null ? <span>a former member</span> : <MemberChip userId={id} density="inline" />);
    const ago = editedAgoWords(updatedAt, now, date);
    const contributors = contributorCount === 1 ? '1 contributor' : `${contributorCount} contributors`;
    return (
        <p className="m-0 flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t border-line-2 pt-3 text-[12px] text-mute" data-wiki-attribution="">
            {template === 'lore' ? (
                <><span>Written by</span>{' '}{who(startedById)}</>
            ) : (
                <>
                    <span>Last edited{ago ? ` ${ago}` : ''} by</span>{' '}{who(lastEditorId)}
                    {startedById !== undefined && startedById !== lastEditorId && <>{' '}<span aria-hidden="true">·</span>{' '}<span>Started by</span>{' '}{who(startedById)}</>}
                </>
            )}
            {contributorCount > 0 && <>{' '}<span aria-hidden="true">·</span>{' '}<span>{contributors}</span></>}
        </p>
    );
}
