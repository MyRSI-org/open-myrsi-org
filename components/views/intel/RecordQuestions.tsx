import React, { useState } from 'react';
import { ActionButton, Field, MemberChip, TextArea } from '../../shared/ui';
import { useData } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { requestInboxRefresh } from '../../../lib/inboxRefresh';
import type { IntelMyQuestion, IntelRecordQuestion } from '../../../lib/intelReads';
import { wordsOf } from './intelClient';
import { IntelUnavailable } from './intelStates';
import { landRecordQuestions, questionOf } from './recordQuestionsModel';
import { useIntelRead } from './useIntelRead';
import { useIntelTime } from './useIntelTime';

interface MyQuestions { questions: IntelMyQuestion[]; cut: boolean }

/** `intel_my_questions`, or null when the answer is not that read (a failed read then says so, never an empty). */
function landMyQuestions(data: unknown): MyQuestions | null {
    const d = data as { intelMyQuestions?: unknown; intelMyQuestionsCut?: unknown } | null;
    if (!d || !Array.isArray(d.intelMyQuestions) || typeof d.intelMyQuestionsCut !== 'boolean') return null;
    const out: IntelMyQuestion[] = [];
    for (const raw of d.intelMyQuestions) {
        const q = questionOf(raw);
        const r = (raw as { report?: Record<string, unknown> | null } | null)?.report;
        if (!q || !r || typeof r.id !== 'string' || (r.summary !== null && typeof r.summary !== 'string') || typeof r.filedAt !== 'string') return null;
        out.push({ ...q, report: { id: r.id, summary: r.summary, filedAt: r.filedAt } });
    }
    return { questions: out, cut: d.intelMyQuestionsCut };
}

/**
 * The filer's answer: an officer's question on the filer's own waiting record, drawn on that record on the subject file
 * with the answer field under it. Mounted only on the reader's own unverified record (`r.own`), so nobody else is offered
 * an answer; the server holds the same line (answerQuestion: only the filer, else the ONE 404). The answer resolves the
 * filer's owed row quietly, so this tab asks its own inbox to read again.
 */
export default function RecordQuestions({ recordId, when }: { recordId: string; when: (iso: string) => string }) {
    const read = useIntelRead<IntelRecordQuestion[]>(`intel_record&id=${encodeURIComponent(recordId)}`, landRecordQuestions);
    if (read.status === 'error') return <IntelUnavailable what="the questions on this report" onRetry={read.retry} className="text-[12px]" testId="record-questions-unavailable" />;
    if (read.status !== 'ready' || !read.data || read.data.length === 0) return null;
    return (
        <ul className="mt-1 flex flex-col gap-2" aria-label="Questions on your report" data-testid="record-questions">
            {read.data.map((q) => <QuestionItem key={q.id} q={q} when={when} onAnswered={read.reread} />)}
        </ul>
    );
}

/**
 * The filer's page's questions (`intel_my_questions`, intel:create): the officers' questions still waiting on the reader's own
 * reports, each under its report's summary with the answer field, for the filer who opens no file (intel:create without
 * intel:view), where the owed row's link lands. Answered, a question leaves the list (the read is the waiting ones); more
 * waiting than one read holds is said. A failed read says so; none waiting draws nothing.
 */
export function FilerQuestions() {
    const { when } = useIntelTime();
    const read = useIntelRead<MyQuestions>('intel_my_questions', landMyQuestions);
    if (read.status === 'error') return <IntelUnavailable what="the questions on your reports" onRetry={read.retry} className="text-[12px]" testId="filer-questions-unavailable" />;
    if (read.status !== 'ready' || !read.data || read.data.questions.length === 0) return null;
    return (
        <section className="mt-4 w-full max-w-[44rem]" aria-label="Questions on your reports" data-testid="filer-questions">
            <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-accent">Questions on your reports</h3>
            <ul className="mt-2 flex flex-col gap-2">
                {read.data.questions.map((q) => <QuestionItem key={q.id} q={q} report={q.report} when={when} onAnswered={read.reread} />)}
            </ul>
            {read.data.cut && <p className="mt-2 text-[12px] text-mute" data-testid="filer-questions-more">More questions are waiting. Answer these and the rest follow.</p>}
        </section>
    );
}

function QuestionItem({ q, report, when, onAnswered }: { q: IntelRecordQuestion; report?: IntelMyQuestion['report']; when: (iso: string) => string; onAnswered: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [answer, setAnswer] = useState('');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const send = async () => {
        const text = answer.trim();
        if (!text) return;
        setBusy(true);
        setProblem(null);
        try {
            await rpcAction('intel:answer_question', { questionId: q.id, answer: text });
            addToast('Answer sent', <i className="fa-solid fa-reply" />, '', { variant: 'success' });
            setAnswer('');
            requestInboxRefresh();
            onAnswered();
        } catch (err) {
            setProblem(wordsOf(err, "Your answer wasn't sent. Try again."));
        } finally {
            setBusy(false);
        }
    };
    return (
        <li className="list-none rounded-[10px] border border-accent-line bg-accent-soft px-3 py-2" data-record-question={q.id}>
            {report && (
                <p className="mb-1.5 text-[12px] leading-snug text-ink-2" data-testid="filer-question-report">
                    <span className="mr-1.5 font-mono text-[9.5px] uppercase tracking-[0.1em] text-mute">Your report, {when(report.filedAt)}</span>
                    {report.summary ?? 'What you wrote is not shown here.'}
                </p>
            )}
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[9.5px] uppercase tracking-[0.1em] text-accent">
                <span className="font-semibold">An officer asked</span>
                {q.askedBy && <MemberChip person={{ id: q.askedBy.id, name: q.askedBy.name, avatarUrl: q.askedBy.avatarUrl }} density="inline" />}
                <span className="text-faint">{when(q.askedAt)}</span>
            </p>
            <p className="mt-1 text-[13px] leading-snug text-ink">{q.question}</p>
            {q.answer !== null ? (
                <p className="mt-1.5 text-[12.5px] leading-snug text-ink-2" data-testid="record-question-answer">
                    <span className="mr-1.5 font-mono text-[9.5px] uppercase tracking-[0.1em] text-mute">Your answer</span>
                    {q.answer}
                </p>
            ) : (
                <form className="mt-2 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }} data-testid="record-question-form">
                    <Field label="Your answer">
                        <TextArea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={2} />
                    </Field>
                    {problem && <p role="alert" className="text-[12px] text-ink-2">{problem}</p>}
                    <div>
                        <ActionButton type="submit" variant="primary" size="sm" loading={busy} disabled={answer.trim() === ''}>Send the answer</ActionButton>
                    </div>
                </form>
            )}
        </li>
    );
}
