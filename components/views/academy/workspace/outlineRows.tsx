import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import apiService from '../../../../services/apiService';
import { ActionButton, Field, Switch, TextInput } from '../../../shared/ui';
import AutoField from '../../../shared/ui/surface/AutoField';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { cx } from '../../../shared/ui/surface/cx';
import { refusalWords } from '../../../shared/ui/surface/refusalWords';
import { useFieldSave, type FieldSaveState } from '../../../shared/ui/surface/useFieldSave';
import { SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { LessonContentEditor } from '../LessonRichText';
import { COMPETENCY_DESCRIPTION_MAX, MINUTES_PROBLEM, OUTLINE_TITLE_MAX, minutesValue, type OutlineKind } from './buildModel';
import { useFieldSend } from './outlineHooks';

/**
 * The outline edited in its rows (Academy 1i; "saves as you type"). A name is typed where it shows and saves itself (the
 * kit's `useFieldSave`): a lesson's minutes and video and a competency's "how it is judged" sit in the row opened under it, a
 * competency's Required as a switch that saves as it flips. Each field sends its own key alone through its update action
 * (`outlinePatch`); a blank name is refused on its line and never sent. A lesson's body keeps its explicit save and the
 * discard question. Add puts a blank row in place with the cursor in it, created on its first name; Delete is asked in the
 * row (`InlineAsk`). A refusal is the server's words in the row, never a toast.
 */

const FALLBACK = "That didn't go through. Try again.";

const NAME_INPUT = cx('-mx-1.5 w-[calc(100%+0.75rem)] min-w-0 rounded-[5px] border border-transparent bg-transparent px-1.5 py-0.5 text-ink',
    'placeholder:text-mute hover:border-line focus:border-accent-line focus:bg-well focus:outline-hidden focus:ring-3 focus:ring-accent-soft read-only:hover:border-transparent');

/**
 * A row's name, typed where it shows (click it, type, leave): it saves itself after a pause, on Enter or on leaving it, and
 * its line says how the save stands. The name as typed shows until the read after it catches up.
 */
export function InlineName({ label, record, value, send, className }: {
    label: string; record: number; value: string; send: (v: string) => Promise<unknown>; className?: string;
}) {
    const save = useFieldSave<string>(send, { record });
    const [draft, setDraft] = useState(value);
    const [seen, setSeen] = useState({ record, value });
    if (seen.record !== record || seen.value !== value) {
        // A new read shows at once unless something typed here is not saved yet, or it is what was typed once trimmed (the
        // read after a save of "Triage " is "Triage": the box keeps the space for the next word).
        setSeen({ record, value });
        if (seen.record !== record || (!save.held && value !== draft.trim())) setDraft(value);
    }
    return (
        <span className="flex min-w-0 flex-1 flex-col">
            <input type="text" aria-label={label} value={draft} maxLength={OUTLINE_TITLE_MAX} autoComplete="off" data-testid="outline-name"
                className={cx(NAME_INPUT, className)}
                onChange={(e) => { setDraft(e.target.value); save.change(e.target.value); }}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); save.flush(); }
                    if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.blur(); }
                }}
                onBlur={save.flush} />
            <SaveLine state={save.state} onRetry={save.retry} />
        </span>
    );
}

// ── Add: a blank row in place ───────────────────────────────────────────────────────────────────────────────────────

const DRAFT_LABEL: Readonly<Record<OutlineKind, string>> = { module: 'Name of the new module', lesson: 'Name of the new lesson', competency: 'Name of the new competency' };
const DRAFT_PLACEHOLDER: Readonly<Record<OutlineKind, string>> = { module: 'Module name', lesson: 'Lesson name', competency: 'Competency name' };

/**
 * A new row, in place, with the cursor in it. It is created on its first name: Enter, or the cursor leaving the row (a new
 * lesson's Prepares for chips are in the row, so picking one first never creates it early). A row left empty goes without a
 * write; Esc drops it. While it is created it stands as typed, and it gives way to the real row with the next read. A
 * refusal stays in the row in the server's words, with Try again.
 */
export function DraftRow({ kind, record, create, onDone, competencies = [], className }: {
    kind: OutlineKind; record: unknown; create: (title: string, outcomeIds: number[]) => Promise<unknown>; onDone: () => void;
    competencies?: ReadonlyArray<{ id: number; title: string }>; className?: string;
}) {
    const [title, setTitle] = useState('');
    const [prepares, setPrepares] = useState<number[]>([]);
    const [state, setState] = useState<FieldSaveState>({ status: 'idle' });
    const [made, setMade] = useState<{ over: unknown } | null>(null);
    const recordRef = useRef(record);
    useLayoutEffect(() => { recordRef.current = record; });
    const inputRef = useRef<HTMLInputElement>(null);
    useEffect(() => { inputRef.current?.focus(); }, []);
    useEffect(() => { if (made && made.over !== record) onDone(); }, [made, record, onDone]);
    const saving = state.status === 'saving';
    const submit = () => {
        if (saving || made) return;
        const t = title.trim();
        if (t === '') { onDone(); return; }
        setState({ status: 'saving' });
        create(t, prepares).then(
            () => { setMade({ over: recordRef.current }); setState({ status: 'idle' }); },
            (err: unknown) => { setState({ status: 'failed', words: refusalWords(err, FALLBACK) }); },
        );
    };
    return (
        <div className={cx('flex min-w-0 flex-col gap-1.5', className)} data-testid={`draft-${kind}`}
            onBlur={(e) => { if (state.status === 'idle' && !e.currentTarget.contains(e.relatedTarget as Node | null)) submit(); }}
            onKeyDown={(e) => { if (e.key === 'Escape' && !saving && !made) { e.preventDefault(); e.stopPropagation(); onDone(); } }}>
            {made
                ? <span className="px-0 py-0.5 text-[13px] text-ink wrap-break-word">{title.trim()}</span>
                : (
                    <input ref={inputRef} type="text" aria-label={DRAFT_LABEL[kind]} placeholder={DRAFT_PLACEHOLDER[kind]} value={title} maxLength={OUTLINE_TITLE_MAX}
                        autoComplete="off" readOnly={saving} className={cx(NAME_INPUT, 'text-[13px]')}
                        onChange={(e) => { setTitle(e.target.value); if (state.status === 'failed') setState({ status: 'idle' }); }}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }} />
                )}
            {kind === 'lesson' && competencies.length > 0 && !made && (
                <span role="group" aria-label="Prepares for" className="flex flex-wrap items-center gap-1.5" data-testid="draft-prepares">
                    {competencies.map((c) => {
                        const on = prepares.includes(c.id);
                        return (
                            // The press keeps the cursor in the name, so a pick never reads as leaving the row.
                            <button key={c.id} type="button" aria-pressed={on} disabled={saving} onMouseDown={(e) => e.preventDefault()}
                                onClick={() => setPrepares((p) => (on ? p.filter((x) => x !== c.id) : [...p, c.id]))}
                                className={cx('rounded-full border px-2 py-0.5 text-[11.5px] max-md:min-h-9',
                                    on ? 'border-accent/40 bg-accent/[0.08] text-ink-2' : 'border-dashed border-line text-mute hover:text-ink')}>
                                {on && <i className="fa-solid fa-check mr-1 text-[9px]" aria-hidden="true" />}{c.title}
                            </button>
                        );
                    })}
                </span>
            )}
            <SaveLine state={state} onRetry={submit} />
        </div>
    );
}

// ── A lesson opened in place ────────────────────────────────────────────────────────────────────────────────────────

type Body = { state: 'loading' } | { state: 'ok'; content: string; videoUrl: string } | { state: 'unavailable' };

/** The lesson's body and video from `academy_lesson`; throws when the answer is not that shape. */
function lessonBodyOf(raw: unknown, lessonId: number): { content: string; videoUrl: string } {
    const l = raw && typeof raw === 'object' ? (raw as { academyLesson?: unknown }).academyLesson : undefined;
    if (!l || typeof l !== 'object') throw new Error('academy_lesson: not the lesson');
    const { lessonId: id, content, videoUrl } = l as { lessonId?: unknown; content?: unknown; videoUrl?: unknown };
    if (id !== lessonId) throw new Error('academy_lesson: another lesson');
    if ((content !== null && typeof content !== 'string') || (videoUrl !== null && typeof videoUrl !== 'string')) throw new Error('academy_lesson: not its shape');
    return { content: content ?? '', videoUrl: videoUrl ?? '' };
}

/**
 * The lesson's minutes: sent on Enter or leaving the field once it is a whole number from 1 to 1,440, or empty for none
 * (null); anything else says so and sends nothing. Typed and not yet sent, it also goes when the row closes.
 */
function MinutesField({ lessonId, value, send }: { lessonId: number; value: number | null; send: (v: number | null) => Promise<unknown> }) {
    const save = useFieldSave<number | null>(send, { record: lessonId });
    const shown = (v: number | null) => (v === null ? '' : String(v));
    const [draft, setDraft] = useState(() => shown(value));
    const [seen, setSeen] = useState(value);
    const [typing, setTyping] = useState(false);
    const [bad, setBad] = useState(false);
    if (seen !== value) {
        setSeen(value);
        if (!save.held && !typing) setDraft(shown(value));
    }
    const type = (text: string) => {
        setDraft(text);
        setBad(false);
        setTyping(true);
        const n = minutesValue(text);
        if (n !== 'bad' && n !== value) save.hold(n);
        else save.drop();
    };
    const commit = () => {
        const n = minutesValue(draft);
        if (n === 'bad') { setBad(true); return; }
        setTyping(false);
        if (n !== value || save.held) save.commit(n);
    };
    return (
        <Field label="Minutes" error={bad ? MINUTES_PROBLEM : undefined}>
            <TextInput type="text" inputMode="numeric" autoComplete="off" value={draft} data-testid="lesson-minutes"
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => type(e.target.value)}
                onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
                onBlur={commit} />
            <SaveLine state={save.state} onRetry={save.retry} />
        </Field>
    );
}

/**
 * A lesson opened in its row: video and minutes, then the body, then Delete. The body and video are not on the course
 * record, so they are read when the row opens and the row says so when they cannot be; the minutes stay editable. Video
 * and minutes save themselves. The body is a document: it keeps its Save, and `onDirty` reports a body written and not
 * saved, so closing the row asks the discard question first.
 */
export function LessonDetails({ courseId, lesson, reload, onDirty, del }: {
    courseId: string; lesson: { id: number; minutes: number | null }; reload: () => void; onDirty: (lessonId: number, dirty: boolean) => void; del: React.ReactNode;
}) {
    const fieldSend = useFieldSend();
    const lessonId = lesson.id;
    const [read, setRead] = useState<{ attempt: number; body: Body } | null>(null);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        let live = true;
        apiService.getStateSubset(`academy_lesson&id=${lessonId}`)
            .then((raw: unknown) => { if (live) setRead({ attempt, body: { state: 'ok', ...lessonBodyOf(raw, lessonId) } }); })
            .catch(() => { if (live) setRead({ attempt, body: { state: 'unavailable' } }); });
        return () => { live = false; };
    }, [lessonId, attempt]);
    const body: Body = read && read.attempt === attempt ? read.body : { state: 'loading' };

    const [content, setContent] = useState<string | null>(null);
    // The body as this row last saved it; until then, as read.
    const [saved, setSaved] = useState<string | null>(null);
    const baseline = saved ?? (body.state === 'ok' ? body.content : '');
    const dirty = body.state === 'ok' && content !== null && content !== baseline;
    useEffect(() => { onDirty(lessonId, dirty); }, [lessonId, dirty, onDirty]);
    useEffect(() => () => { onDirty(lessonId, false); }, [lessonId, onDirty]);
    // The body goes only on Save (commit): nothing waits, so closing the row never sends it.
    const bodySave = useFieldSave<string>((v) => fieldSend('lesson', lessonId, 'content', v).then(() => { setSaved(v); }), { record: lessonId });

    return (
        <div className="flex flex-col gap-3 pt-1" data-testid="lesson-details">
            <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_8rem]">
                {body.state === 'ok' && (
                    <AutoField label="Video" record={lessonId} value={body.videoUrl} placeholder="https://"
                        send={(v) => fieldSend('lesson', lessonId, 'videoUrl', v)} />
                )}
                {/* The cell holds column 1 for the whole wait (the bars come after the delay), so Minutes never moves. */}
                {body.state === 'loading' && (
                    <div className="min-w-0 self-center">
                        <SkeletonRows rows={2} bar="h-3.5" ragged label="Reading the lesson" delay={SKELETON_DELAY_MS} />
                    </div>
                )}
                {body.state === 'unavailable' && (
                    <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 self-center text-[12.5px] text-mute" data-testid="lesson-body-unavailable">
                        The lesson&rsquo;s body and video are unavailable.
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setAttempt((n) => n + 1)}>Try again</ActionButton>
                    </p>
                )}
                <MinutesField lessonId={lessonId} value={lesson.minutes} send={(v) => fieldSend('lesson', lessonId, 'estimatedMinutes', v).then(reload)} />
            </div>
            {body.state === 'ok' && (
                <div className="flex flex-col gap-1.5" data-capture="classified">
                    <span className="text-[12.5px] font-semibold text-ink">Lesson body</span>
                    <LessonContentEditor value={body.content} onChange={setContent} courseId={courseId} />
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {(dirty || bodySave.state.status === 'saving') && (
                            <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={bodySave.state.status === 'saving'} data-testid="lesson-body-save"
                                onClick={() => { if (content !== null) bodySave.commit(content); }}>
                                Save the body
                            </ActionButton>
                        )}
                        <SaveLine state={bodySave.state} onRetry={bodySave.retry} />
                    </span>
                </div>
            )}
            {del}
        </div>
    );
}

// ── A competency opened in place ────────────────────────────────────────────────────────────────────────────────────

/**
 * A competency opened in its row: how it is judged (saves itself), Required to pass (saves as it flips, painted at once and
 * taken back on a refusal, said here), then Delete.
 */
export function CompetencyDetails({ competency, required, onRequired, refusal, reload, del }: {
    competency: { id: number; description: string | null }; required: boolean; onRequired: (next: boolean) => void; refusal: string | undefined;
    reload: () => void; del: React.ReactNode;
}) {
    const fieldSend = useFieldSend();
    return (
        <div className="flex flex-col gap-3 pt-1" data-testid="competency-details">
            <AutoField kind="area" label="How it is judged" record={competency.id} value={competency.description ?? ''} rows={2} maxLength={COMPETENCY_DESCRIPTION_MAX}
                send={(v) => fieldSend('competency', competency.id, 'description', v).then(reload)} />
            <div className="flex flex-col gap-1">
                <Switch label="Required to pass" checked={required} onChange={onRequired} />
                {refusal && (
                    <p role="alert" className="flex items-start gap-1.5 text-[12.5px] text-risk" data-testid="required-refusal">
                        <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                        <span className="min-w-0 wrap-break-word">{refusal}</span>
                    </p>
                )}
            </div>
            {del}
        </div>
    );
}
