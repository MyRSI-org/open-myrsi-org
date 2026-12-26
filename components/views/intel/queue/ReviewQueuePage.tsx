import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNotification } from '../../../../contexts/NotificationContext';
import { formatRelativeTime, formatUserDateTime } from '../../../../lib/time';
import type { IntelRecordRow, IntelSubjectRef } from '../../../../lib/intelReads';
import { INTEL_QUESTION_MAX, INTEL_REASON_MAX, type IntelConfidence, type IntelWord } from '../../../../lib/intelVocab';
import { ActionButton, Field, MonoLabel, Segmented, StatusChip, TextArea } from '../../../shared/ui';
import BeforeAfter from '../../../shared/ui/surface/BeforeAfter';
import ChoiceCard, { CheckCards } from '../../../shared/ui/surface/ChoiceCard';
import ConfidencePips from '../../../shared/ui/surface/ConfidencePips';
import StandingMark from '../../../shared/ui/surface/StandingMark';
import SubjectChip from '../../../shared/ui/surface/SubjectChip';
import { confidenceWord, standingWord } from '../../../shared/ui/surface/intelMeasure';
import { BlockSkeleton, Unavailable } from '../../government/shell/states';
import {
    SURENESS_WORDS, clampLevel, classificationOf, levelChoices, markerChoices, queuePosition, sameSubjectWaiting, alsoWaitingHeading, levelName, shareConsequence,
    suggestedLine,
} from '../flowsModel';
import { intelAct, readIntel, useIntelReader, useIntelRefresh, wordsOf } from '../intelClient';
import type { RaisedAt } from '../bulletins/RaiseBulletinModal';
import EvidenceLinks from '../EvidenceLinks';
import EditReportModal from '../file/EditReportModal';
import MoveReportModal from '../file/MoveReportModal';
import { canEditRecord } from '../file/editRecordModel';
import AskedQuestions from './AskedQuestions';
import QueueDesk from './QueueDesk';
import StandingShift from './StandingShift';

interface QueueRead {
    intelQueue?: IntelRecordRow[];
    intelQueueNext?: string | null;
    intelQueueSubjects?: IntelSubjectRef[];
}

interface Shown { word: IntelWord | null; confidence: IntelConfidence | null; pattern: boolean | null }
interface Preview { before: Shown; after: Shown; patternTripped: boolean | null; acceptedByFiler: boolean }

/** The server's preview as the page draws it, or null when the answer is not one. */
function previewOf(raw: unknown): Preview | null {
    const p = raw as Partial<Preview> | null | undefined;
    const shown = (s: unknown): s is Shown => typeof s === 'object' && s !== null;
    if (!p || typeof p !== 'object' || !shown(p.before) || !shown(p.after)) return null;
    return { before: p.before, after: p.after, patternTripped: typeof p.patternTripped === 'boolean' ? p.patternTripped : null, acceptedByFiler: p.acceptedByFiler === true };
}

type Load = { status: 'loading' } | { status: 'error' } | { status: 'ready'; rows: IntelRecordRow[]; next: string | null; subjects: Map<string, IntelSubjectRef>; /** The last read again failed: what is shown may be out of date. */ stale?: boolean };

interface Props {
    /** The queue's count changed (an acceptance, a rejection): the shell re-reads its section count. */
    onCounted?: () => void;
    /** "Accept and raise a bulletin": the Raise form opens on the subject once the report is accepted. */
    onRaiseBulletin: (subject: IntelSubjectRef, at?: RaisedAt) => void;
    /** The desk's link to Collection (the reader's task, the asks for eyes); null when Collection is not this reader's. */
    onCollection?: (() => void) | null;
}

/** A report's own dialogs, held above the queue so neither closes, with what was typed, when a read again moves the report on. */
interface OnReport { dialog: 'edit' | 'move'; row: IntelRecordRow; subject: IntelSubjectRef | null }

/** The review queue, and the dialog open on one of its reports. */
export default function ReviewQueuePage(props: Props) {
    const { can } = useIntelReader();
    const [on, setOn] = useState<OnReport | null>(null);
    const [wrote, setWrote] = useState(0);
    const close = () => setOn(null);
    const readAgain = () => setWrote((n) => n + 1);
    const onEdit = useCallback((row: IntelRecordRow, subject: IntelSubjectRef | null) => setOn({ dialog: 'edit', row, subject }), []);
    return (
        <>
            <ReviewQueue {...props} wrote={wrote} onEdit={onEdit} />
            {on?.dialog === 'edit' && (
                <EditReportModal record={on.row} subject={on.subject} manage={can('intel:manage')} onMove={() => setOn({ ...on, dialog: 'move' })} onClose={close} onSaved={readAgain} />
            )}
            {on?.dialog === 'move' && <MoveReportModal record={on.row} from={on.subject} readsIndex={can('intel:view')} onClose={close} onMoved={readAgain} />}
        </>
    );
}

/**
 * The review queue (Intelligence 12c / 1f; the verifier's workbench of the 1 Dec directions, in TWO columns): what waits for
 * THIS officer, oldest first, one at a time ("1 of N", and how long the oldest has waited), the verifier's desk quiet above
 * it. The report in focus with the classification the officer sets (only the levels at or below their own are offered), the
 * caveats they hold and the subject's kind, then Accept at that level, Accept and raise a bulletin, Ask the filer, Edit it
 * (intel:manage, or the filer's own), Move it to the right subject, or Reject with a reason; beside it what accepting will
 * do (the server's preview, as they are allowed to see it, the threat word moving on its scale) and the subject's other
 * waiting reports. Rejection is never silent: the filer is told why.
 */
function ReviewQueue({ onCounted, onRaiseBulletin, onCollection = null, wrote, onEdit }: Props & {
    /** One of its reports was edited or moved from the dialog above: read again. */
    wrote: number;
    onEdit: (row: IntelRecordRow, subject: IntelSubjectRef | null) => void;
}) {
    const { addToast } = useNotification();
    const { reader, ladder, markers, can } = useIntelReader();
    const baseId = useId();
    const [load, setLoad] = useState<Load>({ status: 'loading' });
    const [count, setCount] = useState<number | null>(null);
    const [index, setIndex] = useState(0);
    const [nonce, setNonce] = useState(0);

    const reload = useCallback(() => setNonce((n) => n + 1), []);
    useIntelRefresh(reload, 'intel');
    // "Review this one" goes with the report it sat beside, so the report it brings into focus takes the keyboard's focus.
    const jumpedToRef = useRef<string | null>(null);
    const claimFocus = useCallback((id: string) => {
        if (jumpedToRef.current !== id) return false;
        jumpedToRef.current = null;
        return true;
    }, []);

    const shownIdRef = useRef<string | null>(null);
    const heldRef = useRef(0);
    useEffect(() => {
        let live = true;
        const readAgain = async () => {
            const got: IntelRecordRow[] = [];
            const subjects = new Map<string, IntelSubjectRef>();
            let next: string | null = null;
            // The report in focus stays in focus when one before it is decided elsewhere, on whatever page it was reached: what the
            // officer is writing goes with it. Read on to it, or to as many as were loaded (it was decided elsewhere).
            do {
                const d: QueueRead = await readIntel<QueueRead>(next ? `intel_queue&after=${encodeURIComponent(next)}` : 'intel_queue');
                if (!live) return;
                if (!Array.isArray(d.intelQueue)) throw new Error('bad queue page');
                got.push(...d.intelQueue);
                for (const s of d.intelQueueSubjects ?? []) subjects.set(s.id, s);
                next = d.intelQueueNext ?? null;
            } while (next && shownIdRef.current !== null && got.length < heldRef.current && !got.some((r) => r.id === shownIdRef.current));
            const kept = got.findIndex((r) => r.id === shownIdRef.current);
            if (kept >= 0) setIndex(kept);
            setLoad({ status: 'ready', rows: got, next, subjects });
        };
        // A read again that fails keeps what is shown (and being written), said as out of date.
        readAgain().catch(() => { if (live) setLoad((l) => (l.status === 'ready' ? { ...l, stale: true } : { status: 'error' })); });
        readIntel<{ intelQueueCount?: number | null }>('intel_queue_count').then(
            (d) => { if (live) setCount(typeof d.intelQueueCount === 'number' ? d.intelQueueCount : null); },
            () => { if (live) setCount(null); },
        );
        return () => { live = false; };
    }, [nonce, wrote]);

    const rows = load.status === 'ready' ? load.rows : [];
    const at = Math.min(index, Math.max(rows.length - 1, 0));
    const row = rows[at] ?? null;
    useLayoutEffect(() => { shownIdRef.current = row?.id ?? null; heldRef.current = rows.length; });

    // Past the page's end, the next page (oldest first, the server's cursor).
    const older = useCallback(() => {
        if (load.status !== 'ready' || !load.next) return;
        readIntel<QueueRead>(`intel_queue&after=${encodeURIComponent(load.next)}`).then((d) => {
            if (!Array.isArray(d.intelQueue)) return;
            setLoad((l) => (l.status === 'ready' && l.next === load.next ? {
                ...l, rows: [...l.rows, ...(d.intelQueue ?? [])], next: d.intelQueueNext ?? null,
                subjects: new Map([...l.subjects, ...(d.intelQueueSubjects ?? []).map((s) => [s.id, s] as const)]),
            } : l));
        }, () => addToast("Couldn't read the next reports", null, '', { variant: 'error' }));
    }, [load, addToast]);

    const done = (id: string) => {
        setLoad((l) => (l.status === 'ready' ? { ...l, rows: l.rows.filter((r) => r.id !== id) } : l));
        setCount((c) => (c !== null && c > 0 ? c - 1 : c));
        onCounted?.();
    };

    if (load.status === 'loading') {
        return <BlockSkeleton rows={6} label="Loading the review queue" className="rounded-xl border border-line bg-panel p-5" />;
    }
    if (load.status === 'error') {
        return (
            <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="intel-queue-unavailable">
                <Unavailable what="the review queue" onRetry={reload} />
            </div>
        );
    }
    if (!row) {
        return (
            <div className="flex flex-col gap-3">
                <p className="animate-rise flex items-center gap-3 rounded-xl border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="intel-queue-empty">
                    <i className="fa-solid fa-inbox text-[16px] text-faint" aria-hidden="true" />
                    Nothing is waiting for you to review.
                </p>
                <div className="overflow-hidden rounded-xl border border-line bg-panel empty:hidden [&>div]:border-b-0">
                    <QueueDesk can={can} ladder={ladder} onCollection={onCollection} />
                </div>
            </div>
        );
    }

    const subject = row.subjectId ? load.subjects.get(row.subjectId) ?? null : null;
    return (
        <section aria-labelledby={`${baseId}-head`} className="overflow-hidden rounded-xl border border-line bg-panel" data-testid="intel-queue">
            <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line-2 px-4 py-3 md:px-5">
                <h2 id={`${baseId}-head`} className="font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-accent">
                    {count === null ? 'Review queue' : `Review queue · ${count.toLocaleString('en-GB')} waiting`}
                </h2>
                {rows[0] && <MonoLabel size="xs" tone="faint" data-testid="intel-queue-age">{`Oldest filed ${formatRelativeTime(rows[0].createdAt)}`}</MonoLabel>}
                <span className="ml-auto flex items-center gap-1.5">
                    {at > 0 && <ActionButton variant="ghost" size="sm" aria-label="Previous report" onClick={() => setIndex(at - 1)} icon={<i className="fa-solid fa-chevron-left text-[10px]" aria-hidden="true" />} />}
                    <MonoLabel size="xs" tone="ink" className="rounded-md border border-line px-2 py-1" data-testid="intel-queue-position">{queuePosition(at, rows.length, count)}</MonoLabel>
                    {(at < rows.length - 1 || load.next) && (
                        <ActionButton variant="ghost" size="sm" aria-label="Next report" onClick={() => { if (at < rows.length - 1) setIndex(at + 1); else older(); }} icon={<i className="fa-solid fa-chevron-right text-[10px]" aria-hidden="true" />} />
                    )}
                </span>
            </header>
            {load.stale && (
                <p role="status" className="flex flex-wrap items-center gap-x-3 border-b border-line-2 px-4 py-2 text-[12.5px] text-warn md:px-5" data-testid="intel-queue-stale">
                    {"Couldn't read the queue again. This may be out of date."}
                    <ActionButton variant="link" size="sm" onClick={reload}>Try again</ActionButton>
                </p>
            )}
            <QueueDesk can={can} ladder={ladder} onCollection={onCollection} />
            <ReviewOne
                key={row.id}
                row={row}
                subject={subject}
                waiting={sameSubjectWaiting(rows, row)}
                waitingMore={Boolean(load.next)}
                onOpen={(id) => { const i = rows.findIndex((r) => r.id === id); if (i >= 0) { jumpedToRef.current = id; setIndex(i); } }}
                claimFocus={claimFocus}
                reader={reader}
                ladder={ladder}
                raises={can('intel:create')}
                markers={markers}
                readsIndex={can('intel:view')}
                onMoved={reload}
                onEdit={can('intel:create') && canEditRecord(row, can('intel:manage')) ? () => onEdit(row, subject) : null}
                onDone={(how, accepted, at) => {
                    done(row.id);
                    if (how === 'bulletin' && accepted) onRaiseBulletin(accepted, at);
                }}
            />
        </section>
    );
}

function ReviewOne({ row, subject, waiting, waitingMore, onOpen, claimFocus, reader, ladder, markers, raises, readsIndex, onMoved, onEdit, onDone }: {
    row: IntelRecordRow;
    subject: IntelSubjectRef | null;
    waiting: IntelRecordRow[];
    /** The queue has a further page not yet loaded: `waiting` may be short, so its heading carries no figure. */
    waitingMore: boolean;
    /** Bring another waiting report on the same subject into focus. */
    onOpen: (id: string) => void;
    /** True once for the report "Review this one" brought here: its report takes the keyboard's focus as it mounts. */
    claimFocus: (id: string) => boolean;
    reader: ReturnType<typeof useIntelReader>['reader'];
    ladder: ReturnType<typeof useIntelReader>['ladder'];
    markers: ReturnType<typeof useIntelReader>['markers'];
    /** The officer may raise a bulletin (intel:create, the raise's own gate on the server): Accept and raise is drawn only then. */
    raises: boolean;
    readsIndex: boolean;
    /** Moved to another subject, here or by someone else: it still waits, so the queue is read again and it stays in focus. */
    onMoved: () => void;
    /** Edit it, where the server takes the edit from this officer (intel:manage, or their own filing); null: not offered. */
    onEdit: (() => void) | null;
    /** Accept and raise: the bulletin opens at the classification the record was just accepted at (never below it). */
    onDone: (how: 'accept' | 'bulletin' | 'reject' | 'ask', subject?: IntelSubjectRef, at?: RaisedAt) => void;
}) {
    const { addToast } = useNotification();
    const baseId = useId();
    const levels = useMemo(() => levelChoices(ladder, reader), [ladder, reader]);
    const heldMarkers = useMemo(() => markerChoices(markers, reader), [markers, reader]);
    // Chosen against the suggestion it was read with: an edit that changes the suggestion starts again from it.
    const [levelFor, setLevelFor] = useState<{ on: number; level: number } | null>(null);
    const level = levelFor && levelFor.on === row.level ? levelFor.level : clampLevel(row.level, levels);
    const [caveats, setCaveats] = useState<number[]>(() => row.markers.map((m) => m.id).filter((id) => heldMarkers.some((h) => h.id === id)));
    // Chosen for the subject it was read on: one the report is moved to starts at its own kind.
    const [kindFor, setKindFor] = useState<{ on: string | null; kind: 'person' | 'org' } | null>(null);
    const kind = kindFor && kindFor.on === row.subjectId ? kindFor.kind : subject?.kind ?? 'person';
    const [moving, setMoving] = useState(false);
    // The server's preview, held with the choice it answered (a new level or caveat shows nothing until its own lands).
    const [previewed, setPreviewed] = useState<{ key: string; value: Preview | 'failed' } | null>(null);
    const [mode, setMode] = useState<'none' | 'ask' | 'reject'>('none');
    const [words, setWords] = useState('');
    const [asked, setAsked] = useState(0);
    const [busy, setBusy] = useState(false);
    const reportRef = useRef<HTMLElement>(null);
    useEffect(() => { if (claimFocus(row.id)) reportRef.current?.focus(); }, [claimFocus, row.id]);

    // "Accepting this will": the server's preview at the level and caveats chosen, as THIS officer may see it.
    // An edit that moves what the assessment weighs (how sure, where, when) is worked out again too.
    const choice = `${row.id}|${level}|${caveats.join(',')}|${row.subjectId ?? ''}|${row.sureness ?? ''}|${row.occurredAt ?? ''}|${row.place?.key ?? row.place?.text ?? ''}`;
    useEffect(() => {
        let live = true;
        const [reportId, lv, cv] = choice.split('|');
        const t = setTimeout(() => {
            intelAct<unknown>('intel:preview_accept', { reportId, level: Number(lv), markerIds: cv ? cv.split(',').map(Number) : [] }).then(
                (p) => { if (live) setPreviewed({ key: choice, value: previewOf(p) ?? 'failed' }); },
                () => { if (live) setPreviewed({ key: choice, value: 'failed' }); },
            );
        }, 200);
        return () => { live = false; clearTimeout(t); };
    }, [choice]);
    const preview = previewed?.key === choice ? previewed.value : null;

    const classification = classificationOf(level, caveats, ladder, markers);
    const share = shareConsequence(caveats, markers);
    const suggested = suggestedLine(row, ladder);
    const kindChanged = subject !== null && kind !== subject.kind;

    const accept = async (raise: boolean) => {
        if (raise && !raises) return;
        setBusy(true);
        try {
            const res = await intelAct<{ subjectId: string; subject?: IntelSubjectRef | null; acceptedByFiler: boolean }>('intel:accept_report', {
                reportId: row.id, fromSubjectId: row.subjectId, level, markerIds: caveats, ...(subject === null || kindChanged ? { subjectKind: kind } : {}),
            });
            // The subject the server accepted it on, by its own name: never this screen's name over another subject's id.
            const landed = res.subject ?? (subject && subject.id === res.subjectId ? subject : null);
            const unnamed = raise && landed === null;
            addToast(`Accepted at ${classification}`, <i className="fa-solid fa-check" />, '', {
                variant: 'success',
                description: unnamed ? "Its subject couldn't be read, so no bulletin was opened. Raise one from Bulletins."
                    : res.acceptedByFiler ? 'Accepted by its filer: the record says so.' : undefined,
            });
            onDone(raise ? 'bulletin' : 'accept', landed ?? undefined, { level, markerIds: [...caveats] });
        } catch (err) {
            addToast(wordsOf(err, "It wasn't accepted. Try again."), null, '', { variant: 'error' });
            setBusy(false);
            // Moved or changed since this screen read it: the queue is read again, so the officer decides on what it is now.
            if ((err as { code?: unknown } | null)?.code === 'REPORT_MOVED') onMoved();
        }
    };

    const send = async () => {
        const text = words.trim();
        if (!text) return;
        setBusy(true);
        try {
            if (mode === 'ask') {
                await intelAct('intel:ask_report', { reportId: row.id, question: text });
                addToast('Question sent', <i className="fa-solid fa-reply" />, '', { variant: 'success', description: 'The report waits here for the answer.' });
                setMode('none'); setWords(''); setBusy(false); setAsked((n) => n + 1);
            } else {
                await intelAct('intel:reject_report', { reportId: row.id, fromSubjectId: row.subjectId, reason: text });
                addToast('Rejected', null, '', { variant: 'info', description: 'It stays on the file marked rejected, with your reason.' });
                onDone('reject');
            }
        } catch (err) {
            addToast(wordsOf(err, "That wasn't sent. Try again."), null, '', { variant: 'error' });
            setBusy(false);
            if ((err as { code?: unknown } | null)?.code === 'REPORT_MOVED') onMoved();
        }
    };

    const filer = row.filer?.name ?? row.sourceLabel ?? 'a partner';
    const cardHead = 'font-mono text-[10.5px] font-bold uppercase tracking-[0.16em] text-accent';
    return (
        // Two columns at lg (the owner, 1 Dec: two, not the three drawn): the report, the classification and the acts at the
        // left; what accepting will do and the subject's other waiting reports beside them. One column below lg, in document
        // order: the report, the classification, what accepting will do, then the acts that commit it.
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 p-4 md:p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)] lg:grid-rows-[auto_auto_1fr] lg:gap-x-5" data-testid="intel-queue-item" data-report={row.id}>
            <article ref={reportRef} tabIndex={-1} className="min-w-0 rounded-xl border border-line bg-well p-4 lg:col-start-1 lg:row-start-1" data-testid="intel-queue-report">
                <div className="flex flex-wrap items-center gap-2">
                    {subject
                        ? <SubjectChip subject={{ id: subject.id, handle: subject.handle, kind: subject.kind }} density="inline" />
                        : <span className="font-mono text-[14px] font-bold text-ink">No subject</span>}
                    <StatusChip word="Unverified" size="sm" />
                    <MonoLabel size="xs" tone="faint" className="ml-auto">{`Filed ${formatRelativeTime(row.createdAt)} by ${filer}`}</MonoLabel>
                </div>
                <p className="mt-3 whitespace-pre-wrap text-[15px] leading-[1.6] text-ink" data-testid="intel-queue-summary">{row.summary}</p>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                    {row.sureness && <MonoLabel size="xs" tone="mute">{SURENESS_WORDS[row.sureness]}</MonoLabel>}
                    {row.affiliatedOrg && (
                        <span className="flex items-center gap-2" data-testid="intel-queue-affiliation">
                            <MonoLabel size="xs" tone="faint">Affiliation</MonoLabel>
                            <SubjectChip subject={{ id: null, handle: row.affiliatedOrg, kind: 'org' }} density="inline" peek={false} />
                        </span>
                    )}
                    {row.place && <MonoLabel size="xs" tone="mute"><i className="fa-solid fa-location-dot mr-1 text-faint" aria-hidden="true" />{row.place.path ?? row.place.name ?? row.place.text}</MonoLabel>}
                    {row.occurredAt && <MonoLabel size="xs" tone="faint">{formatUserDateTime(row.occurredAt)}</MonoLabel>}
                    {row.taskId && <MonoLabel size="xs" tone="mute">Answers a task</MonoLabel>}
                    {row.own && <MonoLabel size="xs" tone="mute">Your own filing</MonoLabel>}
                </div>
                <EvidenceLinks urls={row.evidenceUrls} className="mt-2" />
                <AskedQuestions recordId={row.id} asked={asked} />
            </article>

            <section aria-label="Classification" className="flex min-w-0 flex-col gap-4 rounded-xl border border-line bg-well p-4 lg:col-start-1 lg:row-start-2" data-testid="intel-queue-classify">
                <div data-testid="intel-queue-levels">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <p aria-hidden="true" className={cardHead}>You set the classification</p>
                        {suggested && <p className="text-[12px] text-mute" data-testid="intel-queue-suggested">{suggested}</p>}
                    </div>
                    <ChoiceCard
                        name={`${baseId}-level`}
                        legend="You set the classification"
                        hideLegend
                        columns={1}
                        density="row"
                        className="mt-2.5"
                        options={levels.map((l) => ({ value: String(l.level), title: l.name, badge: l.level === row.level ? 'Suggested' : `L${l.level}` }))}
                        value={String(level)}
                        onChange={(v) => setLevelFor({ on: row.level, level: Number(v) })}
                    />
                </div>
                {heldMarkers.length > 0 && (
                    <CheckCards
                        name={`${baseId}-caveats`}
                        legend="Caveats"
                        legendStyle="label"
                        density="row"
                        className="border-t border-line-2 pt-3"
                        options={heldMarkers.map((m) => ({ value: String(m.id), title: m.code || m.name, sentence: m.code ? m.name : undefined }))}
                        value={caveats.map(String)}
                        onToggle={(v) => setCaveats((c) => (c.includes(Number(v)) ? c.filter((x) => x !== Number(v)) : [...c, Number(v)].sort((a, b) => a - b)))}
                    />
                )}
                <div className="flex flex-wrap items-end gap-x-6 gap-y-3 border-t border-line-2 pt-3">
                    <div className="flex flex-col gap-1.5">
                        <MonoLabel size="xs" tone="faint" className="tracking-[0.14em]">Subject kind</MonoLabel>
                        <Segmented
                            label="Subject kind"
                            size="sm"
                            options={[{ value: 'person', label: 'Person' }, { value: 'org', label: 'Org' }]}
                            value={kind}
                            onChange={(v) => setKindFor({ on: row.subjectId, kind: v as 'person' | 'org' })}
                        />
                    </div>
                    <div className="min-w-0">
                        <MonoLabel size="xs" tone="faint" className="tracking-[0.14em]">Will read as</MonoLabel>
                        <p className="mt-1 font-mono text-[14px] font-bold text-ink" data-testid="intel-queue-reads-as">{classification}</p>
                    </div>
                </div>
                {share && <p className="-mt-1 text-[12px] leading-[1.5] text-risk-soft" data-testid="intel-queue-share">{share}</p>}
            </section>

            <div className="flex min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-3 lg:row-start-1" data-testid="intel-queue-side">
                <section aria-labelledby={`${baseId}-will`} className="rounded-xl border border-line bg-well p-4" data-testid="intel-queue-will">
                    <h3 id={`${baseId}-will`} className={cardHead}>Accepting this will</h3>
                    {preview === null && <BlockSkeleton rows={2} label="Working out what accepting will do" className="mt-3" />}
                    {preview === 'failed' && <Unavailable className="mt-2" words="Couldn't work out what accepting will do. You can still decide." />}
                    {preview !== null && preview !== 'failed' && (
                        <div className="mt-3 flex flex-col divide-y divide-line-2">
                            <div className="pb-2">
                                <BeforeAfter
                                    label="Threat assessment"
                                    figures={{
                                        before: <StandingMark standing={preview.before.word} size="sm" />,
                                        after: <StandingMark standing={preview.after.word} size="sm" />,
                                        moved: preview.before.word !== preview.after.word,
                                        spoken: preview.before.word === preview.after.word
                                            ? `Threat assessment stays ${standingWord(preview.before.word)}`
                                            : `Threat assessment, ${standingWord(preview.before.word)} to ${standingWord(preview.after.word)}`,
                                    }}
                                />
                                <StandingShift before={preview.before.word} after={preview.after.word} />
                            </div>
                            {preview.before.confidence !== null && preview.after.confidence !== null && (
                                <BeforeAfter
                                    className="py-2"
                                    label="Confidence"
                                    figures={{
                                        before: <ConfidencePips step={preview.before.confidence} size="sm" />,
                                        after: <ConfidencePips step={preview.after.confidence} size="sm" />,
                                        moved: preview.before.confidence !== preview.after.confidence,
                                        spoken: `Confidence, ${confidenceWord(preview.before.confidence)} to ${confidenceWord(preview.after.confidence)}`,
                                    }}
                                />
                            )}
                            {preview.patternTripped && (
                                <p className="flex items-center gap-2 py-2 text-[13px] text-ink"><i className="fa-solid fa-wave-square text-[12px] text-warn" aria-hidden="true" />Trips a pattern: the third sighting at one place this week.</p>
                            )}
                            {preview.acceptedByFiler && (
                                <p className="flex items-center gap-2 py-2 text-[13px] text-mute"><i className="fa-solid fa-user-check text-[12px] text-faint" aria-hidden="true" />You filed this one: the record will say it was accepted by its filer.</p>
                            )}
                        </div>
                    )}
                </section>

                {waiting.length > 0 && (
                    <section aria-labelledby={`${baseId}-also`} className="rounded-xl border border-line bg-well p-4" data-testid="intel-queue-duplicates">
                        <h3 id={`${baseId}-also`} className={cardHead}>{alsoWaitingHeading(waiting.length, waitingMore)}</h3>
                        <ul className="sf-stagger mt-2 flex flex-col divide-y divide-line-2" data-testid="intel-queue-compare">
                            {waiting.map((w) => (
                                <li key={w.id} className="flex flex-col gap-1 py-2.5">
                                    <p className="line-clamp-3 text-[13px] leading-[1.5] text-ink">{w.summary}</p>
                                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                        <MonoLabel size="xs" tone="faint">{`Filed ${formatRelativeTime(w.createdAt)}${w.filer ? ` by ${w.filer.name}` : ''}${w.sureness ? ` · ${SURENESS_WORDS[w.sureness]}` : ''}`}</MonoLabel>
                                        <ActionButton variant="link" size="sm" className="ml-auto" onClick={() => onOpen(w.id)}>Review this one</ActionButton>
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}
            </div>

            <div className="flex min-w-0 flex-col gap-3 self-start lg:col-start-1 lg:row-start-3">
                <div className="flex flex-wrap gap-2" data-testid="intel-queue-acts">
                    <ActionButton variant="ok" loading={busy} onClick={() => { void accept(false); }} icon={<i className="fa-solid fa-check text-[11px]" aria-hidden="true" />} data-testid="intel-queue-accept">
                        {`Accept at ${levelName(level, ladder)}`}
                    </ActionButton>
                    {raises && <ActionButton variant="ghost" disabled={busy} onClick={() => { void accept(true); }} icon={<i className="fa-solid fa-tower-broadcast text-[11px]" aria-hidden="true" />} data-testid="intel-queue-accept-raise">Accept and raise a bulletin</ActionButton>}
                    <ActionButton variant="ghost" disabled={busy} aria-expanded={mode === 'ask'} onClick={() => { setMode(mode === 'ask' ? 'none' : 'ask'); setWords(''); }} icon={<i className="fa-solid fa-reply text-[11px]" aria-hidden="true" />}>
                        {row.filer ? `Ask ${row.filer.name.split(' ')[0]} a question` : 'Ask the filer a question'}
                    </ActionButton>
                    {onEdit && <ActionButton variant="ghost" disabled={busy} onClick={onEdit} icon={<i className="fa-solid fa-pen text-[11px]" aria-hidden="true" />} data-testid="intel-queue-edit">{row.kind === 'encounter' ? 'Edit this encounter' : 'Edit this report'}</ActionButton>}
                    <ActionButton variant="ghost" disabled={busy} onClick={() => setMoving(true)} icon={<i className="fa-solid fa-arrow-right-arrow-left text-[11px]" aria-hidden="true" />} data-testid="intel-queue-move">Move to another subject</ActionButton>
                    <ActionButton variant="danger" disabled={busy} aria-expanded={mode === 'reject'} onClick={() => { setMode(mode === 'reject' ? 'none' : 'reject'); setWords(''); }} icon={<i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />}>Reject with a reason</ActionButton>
                </div>
                {moving && <MoveReportModal record={row} from={subject} readsIndex={readsIndex} onClose={() => setMoving(false)} onMoved={onMoved} />}
                {(mode === 'ask' || mode === 'reject') && (
                    <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }} data-testid={`intel-queue-${mode}`}>
                        <Field label={mode === 'ask' ? 'Your question' : 'Why it is rejected'} hint={mode === 'reject' ? 'The filer and everyone who can read this report see the reason. It stays on the file marked rejected, so the same rumour is not filed again.' : undefined}>
                            <TextArea value={words} onChange={(e) => setWords(e.target.value)} rows={2} maxLength={mode === 'ask' ? INTEL_QUESTION_MAX : INTEL_REASON_MAX} />
                        </Field>
                        <div className="flex gap-2">
                            <ActionButton type="submit" variant={mode === 'ask' ? 'primary' : 'danger'} size="sm" loading={busy} disabled={words.trim() === ''}>{mode === 'ask' ? 'Send the question' : 'Reject it'}</ActionButton>
                            <ActionButton variant="ghost" size="sm" onClick={() => setMode('none')}>Cancel</ActionButton>
                        </div>
                    </form>
                )}
            </div>
        </div>
    );
}
