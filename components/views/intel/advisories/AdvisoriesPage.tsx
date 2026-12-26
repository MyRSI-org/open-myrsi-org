import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useDebouncedValue } from '../../../../hooks/useDebouncedValue';
import { formatUserDate } from '../../../../lib/time';
import type { IntelAdvisoryNotes, IntelAdvisoryRow } from '../../../../lib/intelReads';
import { ADVISORY_REVIEW_DEFAULT_DAYS, ADVISORY_REVIEW_MAX_DAYS, INTEL_ADVISORY_NOTE_MAX, INTEL_REASON_MAX } from '../../../../lib/intelVocab';
import { ActionButton, Field, MonoLabel, StatusChip, TextArea, TextInput, type BarFacet } from '../../../shared/ui';
import FilterBar from '../../../shared/ui/surface/FilterBar';
import Pager from '../../../shared/ui/surface/Pager';
import SubjectChip from '../../../shared/ui/surface/SubjectChip';
import { useCursorPages } from '../../../shared/ui/surface/useCursorPages';
import { useNow } from '../../../shared/ui/surface/useNow';
import { BlockSkeleton, Unavailable } from '../../government/shell/states';
import { ADVISORY_SEVERITIES, aboutReader, advisoryActs, advisoryHeading, classificationOfRefs, dayValue, reviewInstant, type LevelDef } from '../flowsModel';
import { intelAct, readIntel, statusOf, useIntelReader, useIntelRefresh, wordsOf } from '../intelClient';
import ClassificationBand from '../bulletins/ClassificationBand';
import AdvisoryModal from './AdvisoryModal';
import { reviewClock, type ReviewClock } from './advisoriesModel';

interface AdvisoriesRead { intelAdvisories?: IntelAdvisoryRow[]; intelAdvisoriesNext?: string | null; intelAdvisoriesCount?: number | null }

type State = 'open' | 'closed' | 'all';
const STATES: ReadonlyArray<{ key: State; label: string }> = [{ key: 'open', label: 'Open' }, { key: 'closed', label: 'Rescinded' }, { key: 'all', label: 'All' }];
const SEARCH_MAX = 80;
const CLOCK_MS = 60_000;

const SEVERITY_TONE: Readonly<Record<string, 'risk' | 'warn' | 'info' | 'alert'>> = { extreme: 'risk', high: 'alert', caution: 'warn', notice: 'info' };

/**
 * Standing advisories (Intelligence 1g; the Index's advisory filter, `has=advisory`, where the v15 caution board went): every
 * advisory this reader clears (the server's read, `intel_advisories`, filtered by level and caveats before its cap), open
 * first by default, searched by handle or words, on a Pager. Amend, Rescind and Keep sit on their gates (flowsModel
 * advisoryActs): a partner's advisory changes at its source; Keep answers a review that is due.
 */
export default function AdvisoriesPage({ facets }: { facets?: readonly BarFacet[] }) {
    const { ladder, can } = useIntelReader();
    const [state, setState] = useState<State>('open');
    const [typed, setTyped] = useState('');
    const q = useDebouncedValue(typed.trim(), 300);
    const [size, setSize] = useState(25);
    const [amending, setAmending] = useState<IntelAdvisoryRow | null>(null);
    const [count, setCount] = useState<number | null>(null);
    const headRef = useRef<HTMLHeadingElement>(null);
    const baseId = useId();

    const load = useCallback(async (cursor: string | null) => {
        const d = await readIntel<AdvisoriesRead>(`intel_advisories&state=${state}&limit=${size}${q ? `&q=${encodeURIComponent(q)}` : ''}${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`);
        if (!Array.isArray(d.intelAdvisories)) throw new Error('intel_advisories unreadable');
        if (cursor === null) setCount(typeof d.intelAdvisoriesCount === 'number' ? d.intelAdvisoriesCount : null);
        return { rows: d.intelAdvisories, next: d.intelAdvisoriesNext ?? null };
    }, [state, q, size]);
    const pages = useCursorPages<IntelAdvisoryRow, string>(load, `${state}|${q}|${size}`);
    const { refresh } = pages;
    useIntelRefresh(refresh, 'intel');

    const filtered = state !== 'open' || q !== '';
    const refusal = pages.status === 'error' && statusOf(pages.error) === 400 ? "That search couldn't be used. Clear it to see every advisory." : null;
    // The review clocks and Keep's due rule run on the kit's shared minute clock, so an open page turns past due on time.
    const now = useNow(CLOCK_MS);

    return (
        <div className="flex flex-col gap-4" data-testid="intel-advisories">
            <h2 id={`${baseId}-head`} ref={headRef} tabIndex={-1} className="font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-accent" data-testid="intel-advisories-head">{advisoryHeading(count, state, q !== '')}</h2>
            <FilterBar
                label="Filter advisories"
                search={{ value: typed, onChange: setTyped, placeholder: 'Handle or words', label: 'Search advisories', maxLength: SEARCH_MAX }}
                facets={facets}
                quick={{
                    label: 'Show advisories',
                    options: STATES.map((s) => ({ key: s.key, label: s.label, count: null })),
                    value: state,
                    defaultValue: 'open',
                    onChange: (k) => setState(k as State),
                }}
                count={{ shown: null, noun: 'advisories', nounOne: 'advisory', order: 'newest first', narrowedOnly: true }}
                onClearAll={() => { setTyped(''); setState('open'); }}
            />

            {pages.status === 'error' && pages.rows.length === 0 && (
                <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="intel-advisories-unavailable">
                    <Unavailable what="the advisories" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                </div>
            )}
            {pages.status === 'loading' && pages.rows.length === 0 && (
                <BlockSkeleton rows={6} label="Loading the advisories" className="rounded-xl border border-line bg-panel p-5" />
            )}
            {pages.status === 'ready' && pages.rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-xl border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="intel-advisories-empty">
                    <i className="fa-solid fa-triangle-exclamation text-[16px] text-faint" aria-hidden="true" />
                    {filtered ? 'No advisories match.' : 'No advisory you can read is open.'}
                </p>
            )}
            {(pages.rows.length > 0 || pages.page > 1) && (
                <div className="flex min-w-0 flex-col">
                <section aria-labelledby={`${baseId}-head`} className="overflow-hidden rounded-xl border border-line bg-panel">
                    <ul key={pages.page} className="sf-stagger divide-y divide-line-2" aria-label="Advisories" data-testid="intel-advisories-list">
                        {pages.rows.map((a) => (
                            <li key={a.id}>
                                <AdvisoryItem a={a} ladder={ladder} can={can} now={now} onAmend={() => setAmending(a)} onChanged={refresh} />
                            </li>
                        ))}
                    </ul>
                    {pages.status === 'error' && pages.rows.length > 0 && (
                        <div className="border-t border-line-2 px-4 py-2"><Unavailable what="the next page" onRetry={pages.retry} /></div>
                    )}
                </section>
                <Pager className="mt-3"
                    page={pages.page}
                    pages={null}
                    hasNext={pages.hasOlder}
                    busy={pages.status === 'loading'}
                    noun="advisories"
                    nounOne="advisory"
                    words="time"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                    size={size}
                    onSize={setSize}
                    focusRef={headRef}
                    label="Advisory pages"
                />
                </div>
            )}
            {amending && <AdvisoryModal open amend={amending} onClose={() => setAmending(null)} onSaved={refresh} />}
        </div>
    );
}

/**
 * One advisory with its acts on their gates (flowsModel advisoryActs; Notes, Report and Delete as v15 had them). The
 * Advisories page and a subject's file draw the same row; on the file the subject's chip is left out (`showSubject`).
 */
export function AdvisoryItem({ a, ladder, can, now, onAmend, onChanged, showSubject = true }: {
    a: IntelAdvisoryRow; ladder: readonly LevelDef[]; can: (p: string) => boolean; now: number; onAmend: () => void; onChanged: () => void; showSubject?: boolean;
}) {
    const { addToast } = useNotification();
    const { ownHandle } = useIntelReader();
    const about = aboutReader(a, ownHandle, can);
    const acts = advisoryActs(a, can, now, about);
    const [mode, setMode] = useState<'none' | 'rescind' | 'keep' | 'notes' | 'delete'>('none');
    const manage = can('warrant:manage') && can('intel:view');
    const [reason, setReason] = useState('');
    const [day, setDay] = useState(() => dayValue(now, ADVISORY_REVIEW_DEFAULT_DAYS));
    const [busy, setBusy] = useState(false);
    const severity = ADVISORY_SEVERITIES.find((s) => s.value === a.severity);
    const due = a.reviewDueAt !== null && Date.parse(a.reviewDueAt) <= now;

    const run = async (action: string, payload: Record<string, unknown>, done: string) => {
        setBusy(true);
        try {
            await intelAct(action, { advisoryId: a.id, ...payload });
            addToast(done, null, '', { variant: 'success' });
            setMode('none');
            onChanged();
        } catch (err) {
            addToast(wordsOf(err, "That didn't go through. Try again."), null, '', { variant: 'error' });
        } finally {
            setBusy(false);
        }
    };

    const meta = [
        a.foreign ? (a.sourceLabel ? `From ${a.sourceLabel}` : 'From a partner') : a.issuedBy?.name ? `Signed by ${a.issuedBy.name}` : null,
        formatUserDate(a.createdAt),
        !a.open && a.closedAt ? `Rescinded ${formatUserDate(a.closedAt)}${a.closedReason ? `: ${a.closedReason}` : ''}` : null,
    ].filter((x): x is string => typeof x === 'string' && x !== '');
    const clock = reviewClock(a, now);

    return (
        <article className={a.open ? '' : 'opacity-75'} data-testid="intel-advisory" data-advisory={a.id}>
            <ClassificationBand marking={classificationOfRefs(a.level, a.markers, ladder)} testId="intel-advisory-marking" />
            <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:flex-wrap sm:items-start md:px-5">
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <MonoLabel size="sm" tone={SEVERITY_TONE[a.severity] ?? 'mute'} weight="bold">{severity?.label ?? a.severity}</MonoLabel>
                        {showSubject && (a.subject
                            ? <SubjectChip subject={{ id: a.subject.id, handle: a.subject.handle, kind: a.subject.kind }} density="inline" />
                            : <span className="font-mono text-[13.5px] font-semibold text-ink">{a.handle}</span>)}
                        {!a.open && <StatusChip word="Rescinded" size="sm" />}
                        {a.open && due && !a.foreign && <StatusChip word="Past due" size="sm" />}
                    </div>
                    {a.instruction && <p className="text-[15px] font-semibold leading-[1.5] text-ink">{a.instruction}</p>}
                    <p className="text-[13px] leading-[1.55] text-mute">{a.reason}</p>
                    <span className="font-mono text-[12px] text-faint">{meta.join(' · ')}</span>
                </div>
                {clock && <ReviewClockBlock clock={clock} />}
                <div className="flex flex-wrap gap-2 sm:basis-full sm:justify-end" data-testid="intel-advisory-acts">
                    {acts.keep && <ActionButton size="sm" variant="ok" disabled={busy} aria-expanded={mode === 'keep'} onClick={() => setMode(mode === 'keep' ? 'none' : 'keep')}>Keep</ActionButton>}
                    {acts.amend && <ActionButton size="sm" variant="ghost" disabled={busy} onClick={onAmend}>Amend</ActionButton>}
                    {acts.rescind && <ActionButton size="sm" variant="ghost" disabled={busy} aria-expanded={mode === 'rescind'} onClick={() => setMode(mode === 'rescind' ? 'none' : 'rescind')}>Rescind</ActionButton>}
                    <ActionButton size="sm" variant="link" aria-expanded={mode === 'notes'} onClick={() => setMode(mode === 'notes' ? 'none' : 'notes')}>Notes</ActionButton>
                    {manage && !about && <ActionButton size="sm" variant="link" aria-expanded={mode === 'delete'} onClick={() => setMode(mode === 'delete' ? 'none' : 'delete')}>Delete</ActionButton>}
                </div>
            </div>
            {mode === 'notes' && <AdvisoryNotes id={a.id} mayWrite={manage} />}
            {mode === 'delete' && (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-risk/40 bg-risk/5 px-3 py-2" data-testid="intel-advisory-delete">
                    <span className="flex-1 text-[12.5px] text-ink">Delete it with its notes? Rescinding keeps it as history instead.</span>
                    <ActionButton size="sm" variant="danger" loading={busy} onClick={() => { void run('intel:delete_advisory', {}, 'Advisory deleted'); }}>Delete for good</ActionButton>
                    <ActionButton size="sm" variant="ghost" onClick={() => setMode('none')}>Cancel</ActionButton>
                </div>
            )}
            {mode === 'rescind' && (
                <form className="mt-3 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) void run('intel:rescind_advisory', { reason: reason.trim() }, 'Advisory rescinded'); }} data-testid="intel-advisory-rescind">
                    <Field label="Why it is rescinded" hint="It stays on the subject's file as history.">
                        <TextInput value={reason} onChange={(e) => setReason(e.target.value)} maxLength={INTEL_REASON_MAX} />
                    </Field>
                    <div className="flex gap-2">
                        <ActionButton type="submit" size="sm" variant="danger" loading={busy} disabled={reason.trim() === ''}>Rescind it</ActionButton>
                        <ActionButton size="sm" variant="ghost" onClick={() => setMode('none')}>Cancel</ActionButton>
                    </div>
                </form>
            )}
            {mode === 'keep' && (
                <form className="mt-3 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void run('intel:keep_advisory', { reviewDueAt: reviewInstant(day) }, 'Advisory kept'); }} data-testid="intel-advisory-keep">
                    <Field label="Next review by">
                        <TextInput type="date" value={day} min={dayValue(now, 1)} max={dayValue(now, ADVISORY_REVIEW_MAX_DAYS)} onChange={(e) => setDay(e.target.value)} />
                    </Field>
                    <div className="flex gap-2">
                        <ActionButton type="submit" size="sm" variant="ok" loading={busy}>Keep it</ActionButton>
                        <ActionButton size="sm" variant="ghost" onClick={() => setMode('none')}>Cancel</ActionButton>
                    </div>
                </form>
            )}
        </article>
    );
}

/**
 * An open advisory's review clock (x6): when its review is due, the days left or how far past, and the run from when it
 * was issued to its review. A past review is the one warm figure; the bar is decoration (the words say it).
 */
function ReviewClockBlock({ clock }: { clock: ReviewClock }) {
    return (
        <div className="flex w-full flex-col gap-1.5 sm:w-56 sm:flex-none" data-testid="intel-advisory-review">
            <div className="flex items-baseline justify-between gap-3">
                <MonoLabel size="xs" tone="faint">Review due</MonoLabel>
                <span className={`font-mono text-[12px] font-semibold tabular-nums ${clock.past ? 'text-warn' : 'text-ink'}`} data-testid="intel-advisory-review-left">{clock.words}</span>
            </div>
            <span className="font-mono text-[12.5px] text-ink tabular-nums">{formatUserDate(clock.due)}</span>
            <span aria-hidden="true" className="relative block h-1 rounded-full bg-well">
                <span className={`absolute inset-y-0 left-0 rounded-full ${clock.past ? 'bg-warn' : 'bg-mute'}`} style={{ width: `${(clock.fill * 100).toFixed(1)}%` }} />
            </span>
        </div>
    );
}

/**
 * An advisory's field notes: v15's single notes field first, as the carried note, then the thread, newest first (the
 * server's read: one 404 for an advisory the reader does not clear). The box to add one shows only for warrant:manage,
 * the permission the write is on.
 */
function AdvisoryNotes({ id, mayWrite }: { id: string; mayWrite: boolean }) {
    const { addToast } = useNotification();
    const [notes, setNotes] = useState<IntelAdvisoryNotes | 'loading' | 'failed'>('loading');
    const [nonce, setNonce] = useState(0);
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        let live = true;
        readIntel<{ intelAdvisoryNotes?: IntelAdvisoryNotes }>(`intel_advisory_notes&id=${id}`).then(
            (d) => { if (live) setNotes(d.intelAdvisoryNotes ?? 'failed'); },
            () => { if (live) setNotes('failed'); },
        );
        return () => { live = false; };
    }, [id, nonce]);
    const add = async () => {
        if (!text.trim()) return;
        setBusy(true);
        try {
            await intelAct('intel:add_advisory_note', { advisoryId: id, content: text.trim() });
            setText('');
            setNonce((n) => n + 1);
        } catch (err) {
            addToast(wordsOf(err, "The note wasn't added. Try again."), null, '', { variant: 'error' });
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="mt-3 flex flex-col gap-2 rounded-lg border border-line bg-well p-3" data-testid="intel-advisory-notes">
            {notes === 'loading' && <BlockSkeleton rows={2} label="Loading the notes" />}
            {notes === 'failed' && <Unavailable what="the notes" onRetry={() => { setNotes('loading'); setNonce((n) => n + 1); }} />}
            {typeof notes === 'object' && (
                <>
                    {notes.carriedNote && <p className="text-[13px] leading-[1.55] text-ink"><MonoLabel size="xs" tone="faint" className="mr-2">Carried note</MonoLabel>{notes.carriedNote}</p>}
                    {notes.notes.map((n) => (
                        <p key={n.id} className="text-[13px] leading-[1.55] text-ink">
                            <MonoLabel size="xs" tone="faint" className="mr-2">{`${n.author?.name ?? 'A member'} · ${formatUserDate(n.createdAt)}`}</MonoLabel>{n.content}
                        </p>
                    ))}
                    {!notes.carriedNote && notes.notes.length === 0 && <p className="text-[12.5px] text-mute">No field notes yet.</p>}
                    {notes.notesMeta.saturated && <p className="text-[12px] text-mute">Showing the newest notes.</p>}
                </>
            )}
            {mayWrite && (
                <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
                    <TextArea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={INTEL_ADVISORY_NOTE_MAX} aria-label="Add a field note" />
                    <ActionButton type="submit" size="sm" variant="ghost" loading={busy} disabled={text.trim() === ''} className="self-start">Add the note</ActionButton>
                </form>
            )}
        </div>
    );
}
