import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActionButton, Field, MonoLabel, Segmented, SkeletonRows, TextArea } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import { answerDataOf, codeOf, wordsOf, type InterviewSheetView } from '../peopleOpsClient';
import { ReadFailed } from '../ReadFailed';
import { saveWords, type SaveState } from './interviewsModel';

/**
 * The protocol inline: the interview's row opens into its questions, one at a time, and each answer saves as it is written
 * through `hr:save_interview_answer` (the panellist's OWN answer, one question a write, compare-and-set on the row's
 * `updated_at`), so a dropped connection costs nothing and a panel works in parallel. The line says where the answer stands:
 * "Saved 14 s ago", a failed save in words with Try again, a stale one in the server's words with Reload. Score 1 to 5. The
 * end is the verdict and one sentence through `hr:complete_interview`. A caseworker, and everyone once it is complete, reads
 * the combined sheet instead. Nobody who is not seated or a caseworker opens it: the candidate never sees the protocol (the
 * page offers no way in, and the server refuses the read).
 */

type Act = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

export interface InterviewProtocolProps {
    interviewId: string;
    viewerId: number;
    load: (id: string) => Promise<InterviewSheetView>;
    act: Act;
    nameOf: (id: number) => string;
    /** The parallel panel line (who else is scoring), or null. */
    panel: string | null;
    onCompleted: () => void;
    /** The clock for "Saved 14 s ago" (tests pass their own). */
    clock?: () => number;
}

const SENTENCE_MAX = 280;
const TEXT_SAVE_MS = 800;
const SCORES = [1, 2, 3, 4, 5] as const;

interface Draft { text: string; score: number | null }

export default function InterviewProtocol({ interviewId, viewerId, load, act, nameOf, panel, onCompleted, clock = Date.now }: InterviewProtocolProps) {
    const [sheet, setSheet] = useState<InterviewSheetView | null>(null);
    const [readError, setReadError] = useState<string | null>(null);
    const [index, setIndex] = useState(0);
    const [drafts, setDrafts] = useState<Record<number, Draft>>({});
    const [states, setStates] = useState<Record<number, SaveState>>({});
    // The same states, read by Complete after it has awaited every save (a render's copy would be stale by then).
    const statesRef = useRef<Record<number, SaveState>>({});
    const putState = useCallback((questionId: number, s: SaveState) => {
        statesRef.current = { ...statesRef.current, [questionId]: s };
        setStates(statesRef.current);
    }, []);
    const [tick, setTick] = useState(() => clock());
    const tokensRef = useRef(new Map<number, string>());
    const chainRef = useRef(new Map<number, Promise<void>>());
    const timersRef = useRef(new Map<number, ReturnType<typeof setTimeout>>());
    const [recommended, setRecommended] = useState<'yes' | 'no' | ''>('');
    const [sentence, setSentence] = useState('');
    const [completing, setCompleting] = useState(false);
    const [completeWords, setCompleteWords] = useState<{ words: string; stale: boolean } | null>(null);

    const read = useCallback(() => {
        load(interviewId).then((s) => {
            // The viewer's own answers seed the drafts and the compare-and-set tokens (a first save sends none).
            const mine: Record<number, Draft> = {};
            tokensRef.current = new Map();
            for (const a of s.answers) {
                if (s.seat !== null && !s.completedAt && a.scorerId !== viewerId) continue;
                if (a.scorerId === viewerId) {
                    mine[a.questionId] = { text: a.text, score: a.score };
                    tokensRef.current.set(a.questionId, a.updatedAt);
                }
            }
            chainRef.current = new Map();
            setReadError(null);
            setDrafts(mine);
            statesRef.current = {};
            setStates({});
            setSheet(s);
        }, (err) => setReadError(wordsOf(err, "Couldn't read the interview.")));
    }, [load, interviewId, viewerId]);
    useEffect(() => { read(); }, [read]);

    // "Saved 14 s ago" moves on while a saved line is on screen.
    const anySaved = Object.values(states).some((s) => s.status === 'saved');
    useEffect(() => {
        if (!anySaved) return undefined;
        const t = setInterval(() => setTick(clock()), 1000);
        return () => clearInterval(t);
    }, [anySaved, clock]);
    useEffect(() => () => { for (const t of timersRef.current.values()) clearTimeout(t); }, []);

    /** One write: this question's own answer. Saves of one question run in turn, so each carries the token the last one got. */
    const save = useCallback((questionId: number, patch: { text?: string; score?: number }) => {
        const prev = chainRef.current.get(questionId) ?? Promise.resolve();
        const run = prev.then(async () => {
            putState(questionId, { status: 'saving' });
            const base = tokensRef.current.get(questionId);
            try {
                const res = answerDataOf(await act('hr:save_interview_answer', { interviewId, questionId, ...patch, ...(base ? { baseUpdatedAt: base } : {}) })) as { updatedAt?: unknown } | undefined;
                if (typeof res?.updatedAt === 'string') tokensRef.current.set(questionId, res.updatedAt);
                const now = clock();
                setTick(now);
                putState(questionId, { status: 'saved', at: now });
            } catch (err) {
                const code = codeOf(err);
                const stale = code === 'ANSWER_STALE' || code === 'INTERVIEW_COMPLETE';
                putState(questionId, stale
                    ? { status: 'stale', words: wordsOf(err, 'Your answer was saved somewhere else. Reload to see it.') }
                    : { status: 'failed', words: wordsOf(err, 'Check your connection and try again.') });
            }
        });
        chainRef.current.set(questionId, run);
    }, [act, interviewId, clock, putState]);

    /** Try again: the question's whole answer as it stands (its text and, when given, its score). */
    const retry = useCallback((questionId: number) => {
        const d = drafts[questionId] ?? { text: '', score: null };
        save(questionId, { text: d.text, ...(d.score !== null ? { score: d.score } : {}) });
    }, [drafts, save]);

    const flush = useCallback((questionId: number) => {
        const t = timersRef.current.get(questionId);
        if (t === undefined) return;
        clearTimeout(t);
        timersRef.current.delete(questionId);
        save(questionId, { text: drafts[questionId]?.text ?? '' });
    }, [drafts, save]);

    if (readError) return <ReadFailed what="the interview" words={readError} onRetry={() => { setReadError(null); read(); }} />;
    if (!sheet) return <SkeletonRows rows={3} ragged label="Reading the protocol" delay={SKELETON_DELAY_MS} className="px-4 py-4" />;

    const questions = sheet.questions;
    const working = sheet.seat !== null && !sheet.completedAt;

    if (!working) {
        // The combined sheet: every answer by question, then the verdict.
        const v = sheet.verdict;
        return (
            <div className="flex flex-col gap-4 px-4 py-4" data-interview-sheet="read">
                {questions.length === 0 && <p className="text-[12.5px] text-mute">This interview has no protocol.</p>}
                {questions.map((q, i) => {
                    const answers = sheet.answers.filter((a) => a.questionId === q.id);
                    return (
                        <div key={q.id} className="flex flex-col gap-1.5">
                            <MonoLabel size="xs" tone="dim">{`Question ${i + 1} of ${questions.length}`}</MonoLabel>
                            <p className="text-[13.5px] font-semibold text-ink">{q.text}</p>
                            {answers.length === 0 ? <p className="text-[12.5px] text-mute">No answer</p> : answers.map((a) => (
                                <p key={`${a.questionId}-${a.scorerId ?? 0}`} className="text-[12.5px] text-ink-2">
                                    <span className="font-semibold text-ink">{a.scorerId ? nameOf(a.scorerId) : 'A panellist'}</span>
                                    {a.score !== null ? ` · ${a.score} of 5` : ''}
                                    {a.text ? `: ${a.text}` : ''}
                                </p>
                            ))}
                        </div>
                    );
                })}
                {v && (
                    <p className="text-[13px] text-ink-2" data-interview-verdict="">
                        <span className={cx('font-semibold', v.recommended ? 'text-ok' : 'text-risk')}>{v.recommended ? 'Recommended' : 'Not recommended'}</span>
                        {v.finalScore !== null ? ` · ${v.finalScore} of 5` : ''}
                        {v.sentence ? `. ${v.sentence}` : ''}
                    </p>
                )}
            </div>
        );
    }

    const atVerdict = index >= questions.length;
    const q = atVerdict ? null : questions[index];
    const draft = q ? drafts[q.id] ?? { text: '', score: null } : null;
    const state = q ? states[q.id] ?? { status: 'idle' as const } : null;
    const line = state ? saveWords(state, tick) : null;
    const go = (to: number) => { if (q) flush(q.id); setIndex(Math.max(0, Math.min(questions.length, to))); };

    // The verdict step lists every answer not yet saved: in flight, failed (Try again) or stale (Reload). Complete waits
    // for the ones in flight and is held while one has failed, so no answer drops out of the sheet unsaid.
    const unsaved = questions
        .map((qq, i) => ({ qq, i, s: states[qq.id] }))
        .filter((x): x is { qq: typeof x.qq; i: number; s: SaveState } => !!x.s && (x.s.status === 'saving' || x.s.status === 'failed' || x.s.status === 'stale'));
    const lost = (s: SaveState) => s.status === 'failed' || s.status === 'stale';
    const held = unsaved.some((x) => lost(x.s));

    const complete = async () => {
        if (!recommended || sentence.trim() === '' || completing) return;
        setCompleting(true);
        setCompleteWords(null);
        for (const id of [...timersRef.current.keys()]) flush(id);
        await Promise.all([...chainRef.current.values()]);
        if (Object.values(statesRef.current).some(lost)) {
            setCompleting(false);
            return;
        }
        try {
            await act('hr:complete_interview', { interviewId, recommended: recommended === 'yes', sentence: sentence.trim(), baseUpdatedAt: sheet.updatedAt });
            onCompleted();
        } catch (err) {
            const code = codeOf(err);
            setCompleteWords({ words: wordsOf(err, "That wasn't saved. Try again."), stale: code === 'INTERVIEW_CHANGED' || code === 'INTERVIEW_COMPLETE' });
        } finally {
            setCompleting(false);
        }
    };

    return (
        <div className="flex flex-col gap-4 border-t border-line-2 px-4 py-4" data-interview-sheet="work">
            <div className="flex min-w-0 items-center gap-3">
                <MonoLabel size="xs" tone="accent" weight="bold" className="shrink-0">
                    {atVerdict ? 'Verdict' : `Question ${index + 1} of ${questions.length}`}
                </MonoLabel>
                <span aria-hidden="true" className="h-[3px] min-w-6 flex-1 overflow-hidden rounded-full bg-line">
                    <span className="block h-full rounded-full bg-accent" style={{ width: `${questions.length === 0 ? 100 : Math.round((Math.min(index, questions.length) / questions.length) * 100)}%` }} />
                </span>
                {line && (
                    <span role="status" data-save-state={state?.status} className={cx('shrink-0 font-mono text-[10.5px]', state?.status === 'failed' || state?.status === 'stale' ? 'text-risk' : 'text-mute')}>
                        {line}
                    </span>
                )}
            </div>

            {q && draft ? (
                <>
                    <p className="text-[15px] font-semibold leading-snug text-ink" id={`q-${q.id}`}>{q.text}</p>
                    <TextArea
                        rows={4}
                        aria-labelledby={`q-${q.id}`}
                        value={draft.text}
                        maxLength={4000}
                        data-testid="interview-answer"
                        onChange={(e) => {
                            const text = e.target.value;
                            setDrafts((d) => ({ ...d, [q.id]: { ...(d[q.id] ?? { text: '', score: null }), text } }));
                            const prev = timersRef.current.get(q.id);
                            if (prev !== undefined) clearTimeout(prev);
                            timersRef.current.set(q.id, setTimeout(() => { timersRef.current.delete(q.id); save(q.id, { text }); }, TEXT_SAVE_MS));
                        }}
                        onBlur={() => flush(q.id)}
                    />
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                        <span className="flex items-center gap-2" role="group" aria-label="Score">
                            <MonoLabel size="xs" tone="dim">Score</MonoLabel>
                            {SCORES.map((n) => (
                                <button
                                    key={n}
                                    type="button"
                                    aria-pressed={draft.score === n}
                                    data-score={n}
                                    className={cx(
                                        'inline-flex size-8 items-center justify-center rounded-[7px] border text-[12px] font-semibold tabular-nums max-md:size-11',
                                        draft.score === n ? 'border-accent bg-accent text-pick-ink' : 'border-line bg-panel text-ink-2 hover:border-line-strong',
                                    )}
                                    onClick={() => {
                                        setDrafts((d) => ({ ...d, [q.id]: { ...(d[q.id] ?? { text: '', score: null }), score: n } }));
                                        save(q.id, { score: n });
                                    }}
                                >
                                    {n}
                                </button>
                            ))}
                        </span>
                        <span className="ml-auto flex items-center gap-2">
                            {state?.status === 'failed' && (
                                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => retry(q.id)}>Try again</ActionButton>
                            )}
                            {state?.status === 'stale' && <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={read}>Reload</ActionButton>}
                            {index > 0 && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => go(index - 1)}>Back</ActionButton>}
                            <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={() => go(index + 1)} data-testid="interview-next">Next</ActionButton>
                        </span>
                    </div>
                </>
            ) : (
                <div className="flex flex-col gap-3" data-interview-verdict-form="">
                    <Segmented
                        label="Your verdict"
                        size="sm"
                        options={[{ value: 'yes', label: 'Recommend' }, { value: 'no', label: "Don't recommend" }]}
                        value={recommended}
                        onChange={(v) => setRecommended(v as 'yes' | 'no')}
                    />
                    <Field label="One sentence for the case log" required aside={`${sentence.length} / ${SENTENCE_MAX}`}>
                        <TextArea rows={2} value={sentence} maxLength={SENTENCE_MAX} onChange={(e) => setSentence(e.target.value)} data-testid="interview-sentence" />
                    </Field>
                    {unsaved.length > 0 && (
                        <div className="rounded-lg border border-line-2 bg-well px-3 py-2.5" data-unsaved-answers="">
                            <p className="text-[12.5px] text-ink-2">{held ? 'Not every answer is saved. Complete waits until they are.' : 'Saving your answers.'}</p>
                            <ul className="mt-1.5 flex flex-col gap-1 list-none">
                                {unsaved.map(({ qq, i, s }) => (
                                    <li key={qq.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]" data-save-state={s.status} data-question={qq.id}>
                                        <span className="font-semibold text-ink">{`Question ${i + 1}`}</span>
                                        <span className={lost(s) ? 'text-risk' : 'text-mute'}>{saveWords(s, tick)}</span>
                                        {s.status === 'failed' && <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => retry(qq.id)}>Try again</ActionButton>}
                                        {s.status === 'stale' && <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={read}>Reload</ActionButton>}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {completeWords && (
                        <p role="alert" className="flex flex-wrap items-center gap-2 text-[12.5px] text-risk">
                            {completeWords.words}
                            {completeWords.stale && <ActionButton variant="link" size="sm" onClick={read}>Reload</ActionButton>}
                        </p>
                    )}
                    <span className="flex items-center justify-end gap-2">
                        {questions.length > 0 && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => go(questions.length - 1)}>Back</ActionButton>}
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={completing} disabled={!recommended || sentence.trim() === '' || held} onClick={() => { void complete(); }} data-testid="interview-complete">
                            Complete
                        </ActionButton>
                    </span>
                </div>
            )}

            {panel && <p className="border-t border-line-2 pt-3 text-[12px] text-mute" data-panel-line="">{panel}</p>}
        </div>
    );
}
