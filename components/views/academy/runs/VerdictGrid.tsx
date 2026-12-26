import React, { useRef, useState } from 'react';
import { academyErrWords } from '../academyRefusal';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Dial, Modal, SignedLine, VerdictCell } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { ACADEMY_WORDS, isHeldOwn } from '../../../../lib/academy';
import type { AcademyRosterLine, AcademyRunRecord } from '../../../../lib/academyReads';
import type { AcademyOutcomeVerdict } from '../../../../types';
import { PersonChip } from '../learning/learningParts';
import AttendanceMarks from './AttendanceMarks';
import { useAttendanceMarks } from './useAttendanceMarks';
import { attendanceWords, lessonsWords, marksOpen } from './runModel';
import { columnPlan, judgeable, ownLeftWords, readiness, readyIds, readyWords, verdictOn, verdictsOpen } from './gridModel';

/**
 * The verdict grid: people down, competencies across (a required one starred), a kit VerdictCell in each (Competent or Not yet, a not yet saved only with its note;
 * nobody's verdict hatched NOT ASSESSED). On a dated run each row carries the learner's attendance, tapped here as on the roster, since it decides what can be
 * judged: a cell is a control only for a learner marked present or late, still on the run and not yet recommended (`gridModel` judgeable), and a column's All
 * competent and Clear act on exactly those, the rest counted and left. Each row's ready to recommend is the kit Dial over its required competencies with the server's
 * flag in words; "Recommend N for certification" sends the N the server says are ready (`readyToRecommend`), never a count of ours. Under it, the signed line of what
 * the last cell wrote. Every control is for whoever passes the run's gate (`mayRun`), hidden otherwise; the whole grid then reads back. An instructor's own line
 * reads back too (lib/academy.ts `isHeldOwn`), left out of every column and of Recommend, and says who assesses them; a Learning Manager's does not. A table from md
 * up (its learner column held while the competencies scroll across); below md, each learner a stack.
 */

/** The refusal's own words, never its support reference. */
const errWords = academyErrWords;
const count = (n: number) => n.toLocaleString('en-GB');
const WORD: Readonly<Record<AcademyOutcomeVerdict, string>> = Object.freeze({ competent: 'Competent', not_yet_competent: 'Not yet' });
/** A column head inside the card, under its accent header: quiet. */
const HEAD = 'font-mono text-[10px] font-normal uppercase tracking-[0.12em] text-faint';

interface LastCell { verdict: AcademyOutcomeVerdict; competency: string; whom: string; at: string; note: string | null }

export default function VerdictGrid({ run, mayRun, reload, paged = run.roster.next !== null }: { run: AcademyRunRecord; mayRun: boolean; reload: () => void; paged?: boolean }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const { currentUser, hasPermission } = useAuth();
    const canManage = hasPermission('academy:manage');
    const held = (line: AcademyRosterLine) => isHeldOwn(line.learner.id, currentUser?.id, canManage);
    const fmt = useFormatDate();
    const marks = useAttendanceMarks(run, reload);
    const [pending, setPending] = useState<Map<string, AcademyOutcomeVerdict>>(() => new Map());
    const [last, setLast] = useState<LastCell | null>(null);
    const [clearing, setClearing] = useState<{ id: number; title: string; ids: string[]; own: boolean } | null>(null);
    // Why the clear did not go through, said in its dialog (a toast is under the backdrop); a new clear starts without it.
    const [clearRefusal, setClearRefusal] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const busyRef = useRef<string | null>(null);
    const rows = run.roster.rows;
    const comps = run.competencies;
    const required = comps.filter((c) => c.required).map((c) => c.id);
    const dated = !run.isImplicit;
    const marking = dated && marksOpen(run);
    const key = (enrollmentId: string, outcomeId: number) => `${enrollmentId}:${outcomeId}`;

    // A verdict is shown from its tap; once a record read again carries it, the tap's copy goes (as the rows render).
    const [seenRows, setSeenRows] = useState(rows);
    if (seenRows !== rows) {
        setSeenRows(rows);
        if (pending.size > 0) {
            const n = new Map(pending);
            for (const r of rows) for (const v of r.verdicts) if (n.get(key(r.enrollmentId, v.outcomeId)) === v.verdict) n.delete(key(r.enrollmentId, v.outcomeId));
            if (n.size !== pending.size) setPending(n);
        }
    }
    const shown = (line: AcademyRosterLine, outcomeId: number) => pending.get(key(line.enrollmentId, outcomeId)) ?? verdictOn(line, outcomeId);
    const by = currentUser?.name ?? 'you';
    const fail = (err: unknown) => addToast(errWords(err) ?? "That didn't go through. Try again.", null, '', { variant: 'error' });

    /** One write at a time for the column and Recommend; a cell saves on its own. */
    const once = async (k: string, fn: () => Promise<void>, onFail: (err: unknown) => void = fail) => {
        if (busyRef.current !== null) return;
        busyRef.current = k;
        setBusy(k);
        try { await fn(); } catch (err) { onFail(err); } finally { busyRef.current = null; setBusy(null); }
    };

    const judge = async (line: AcademyRosterLine, comp: { id: number; title: string }, verdict: AcademyOutcomeVerdict, note: string | null) => {
        const k = key(line.enrollmentId, comp.id);
        setPending((p) => new Map(p).set(k, verdict));
        try {
            await rpcAction('academy:assess_outcome', { enrollmentId: line.enrollmentId, outcomeId: comp.id, verdict, ...(note ? { note } : {}) });
            setLast({ verdict, competency: comp.title, whom: line.learner.name, at: new Date().toISOString(), note });
            reload();
        } catch (err) {
            setPending((p) => { const n = new Map(p); n.delete(k); return n; });
            fail(err);
        }
    };
    const allCompetent = (comp: { id: number; title: string }) => {
        const plan = columnPlan(rows, run, comp.id, shown, held);
        return once(`all-${comp.id}`, async () => {
            const res = await rpcAction('academy:assess_outcomes_bulk', { sessionId: run.id, outcomeId: comp.id, verdict: 'competent', enrollmentIds: plan.competent }) as { assessed?: unknown; notPresent?: unknown } | null;
            // The server's count, or no count at all: never the browser's own guess at what landed.
            const assessed = typeof res?.assessed === 'number' ? res.assessed : null;
            const left = plan.left + (typeof res?.notPresent === 'number' ? res.notPresent : 0);
            addToast(assessed === null ? `All competent on ${comp.title} sent. The grid is read again.`
                : `${count(assessed)} judged competent on ${comp.title}${left > 0 ? ` · ${count(left)} not there, left as they were` : ''}${ownLeftWords(plan.own.competent, res)}`, null, '', { variant: 'success' });
            setLast({ verdict: 'competent', competency: comp.title, whom: assessed === null ? 'the column' : `${count(assessed)} ${assessed === 1 ? 'learner' : 'learners'}`, at: new Date().toISOString(), note: null });
            reload();
        });
    };
    const clear = (c: { id: number; title: string; ids: string[]; own: boolean }) => once(`clear-${c.id}`, async () => {
        setClearRefusal(null);
        const res = await rpcAction('academy:clear_outcomes', { sessionId: run.id, outcomeId: c.id, enrollmentIds: c.ids }) as { cleared?: unknown } | null;
        const n = typeof res?.cleared === 'number' ? res.cleared : null;
        addToast(n === null ? `Verdicts on ${c.title} cleared. The grid is read again.` : `${count(n)} ${n === 1 ? 'verdict' : 'verdicts'} on ${c.title} cleared${ownLeftWords(c.own, res)}`, null, '', { variant: 'success' });
        setClearing(null);
        reload();
    }, (err) => setClearRefusal(errWords(err) ?? "That didn't go through. Try again."));
    const ready = readyIds(rows);
    const recommend = () => once('recommend', async () => {
        const res = await rpcAction('academy:recommend_enrollments_bulk', { sessionId: run.id, enrollmentIds: ready }) as { recommended?: unknown; skipped?: unknown } | null;
        const done = typeof res?.recommended === 'number' ? res.recommended : null;
        const skipped = typeof res?.skipped === 'number' ? res.skipped : 0;
        addToast(done === null ? 'Recommendations sent. The grid is read again.'
            : `${count(done)} recommended for certification${skipped > 0 ? ` · ${count(skipped)} not taken` : ''}${ownLeftWords(false, res)}`, null, '', { variant: 'success' });
        reload();
    });

    if (comps.length === 0) return <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="grid-no-competencies">This course has no competencies to judge.</p>;
    if (rows.length === 0) return <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="grid-none">Nobody is on it yet.</p>;

    return (
        <div data-testid="verdict-grid">
            <div className="md:overflow-x-auto" data-testid="grid-scroll">
                <table className="w-full border-collapse text-left max-md:block">
                    <thead className={cx('max-md:block', !mayRun && 'max-md:hidden')}>
                        <tr className="border-b border-line-2 max-md:flex max-md:flex-col max-md:divide-y max-md:divide-line-2">
                            <th scope="col" className={cx(HEAD, 'px-4 py-2 align-bottom max-md:hidden md:min-w-[260px] md:sticky md:left-0 md:z-base md:bg-panel')}>{marking ? 'Learner · on the night' : 'Learner'}</th>
                            {comps.map((c) => {
                                const plan = mayRun ? columnPlan(rows, run, c.id, shown, held) : null;
                                return (
                                    <th key={c.id} scope="col" className="px-4 py-2 align-bottom max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1 md:min-w-[204px] md:px-3" data-testid="grid-column">
                                        <span className="block text-[12px] font-semibold text-ink-2 max-md:flex-1">
                                            {c.title}
                                            {c.required
                                                ? <span className="ml-1 text-accent" aria-hidden="true">*</span>
                                                : <span className={cx(HEAD, 'ml-1.5')}>Optional</span>}
                                            {c.required && <span className="sr-only"> (required)</span>}
                                        </span>
                                        {plan && (plan.competent.length > 0 || plan.clear.length > 0) && (
                                            <span className="flex flex-wrap gap-x-3 md:mt-1">
                                                {plan.competent.length > 0 && (
                                                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" loading={busy === `all-${c.id}`} data-testid="column-all-competent"
                                                        aria-label={`All competent on ${c.title}`} onClick={() => void allCompetent(c)}>
                                                        All competent
                                                    </ActionButton>
                                                )}
                                                {plan.clear.length > 0 && (
                                                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" data-testid="column-clear"
                                                        aria-label={`Clear ${c.title}`} onClick={() => { setClearRefusal(null); setClearing({ id: c.id, title: c.title, ids: plan.clear, own: plan.own.clear }); }}>
                                                        Clear
                                                    </ActionButton>
                                                )}
                                            </span>
                                        )}
                                    </th>
                                );
                            })}
                            <th scope="col" className={cx(HEAD, 'px-4 py-2 align-bottom max-md:hidden md:min-w-[150px]')}>Ready to recommend</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 max-md:block sf-stagger">
                        {rows.map((l) => {
                            const own = held(l);
                            const open = mayRun && !own && judgeable(l, run);
                            const att = marks.shown(l);
                            const r = readiness(l, run, required, own);
                            return (
                                <tr key={l.enrollmentId} className="max-md:flex max-md:flex-col max-md:gap-2.5 max-md:px-4 max-md:py-3" data-testid="grid-row" data-judgeable={open || undefined}>
                                    <th scope="row" className="text-left font-normal align-top md:px-4 md:py-2.5 md:sticky md:left-0 md:z-base md:bg-panel">
                                        <PersonChip person={l.learner} className="min-w-0" />
                                        <p className="mt-1 font-mono text-[11px] tabular-nums text-mute">{`${lessonsWords(l.lessonsDone, l.lessonsTotal)}${l.lessonsTotal > 0 ? ' lessons' : ''}`}</p>
                                        {dated && (
                                            <div className="mt-1.5">
                                                {marking && mayRun && !own
                                                    ? <AttendanceMarks value={att} label={`Attendance for ${l.learner.name}`} busy={marks.pending.has(l.enrollmentId)} onChange={(m) => void marks.mark(l, m)} />
                                                    : <span className="text-[12px] text-ink-2" data-testid="grid-attendance">{marksOpen(run) ? attendanceWords(att) : 'Not started'}</span>}
                                            </div>
                                        )}
                                        {mayRun && own && verdictsOpen(l) && run.status !== 'cancelled' && (
                                            <p className="mt-1 text-[12px] text-mute" data-testid="grid-own">{ACADEMY_WORDS.SELF_ASSESS.words}</p>
                                        )}
                                    </th>
                                    {comps.map((c) => (
                                        <td key={c.id} className="align-top max-md:flex max-md:flex-col max-md:gap-1 md:px-3 md:py-2.5" data-testid="grid-cell">
                                            <span aria-hidden="true" className="text-[12px] text-ink-2 md:hidden">{c.title}{c.required ? ' *' : ''}</span>
                                            <VerdictCell
                                                verdict={shown(l, c.id)}
                                                label={`${c.title}, ${l.learner.name}`}
                                                onVerdict={open ? (v, note) => judge(l, c, v, note) : undefined}
                                                className="max-md:max-w-[320px]"
                                            />
                                        </td>
                                    ))}
                                    <td className="align-top md:px-4 md:py-2.5" data-testid="grid-ready">
                                        <span className="flex items-center gap-2">
                                            <Dial value={r.done} max={r.of} size={28} tone={r.tone === 'ok' ? 'ok' : r.tone === 'warn' ? 'warn' : 'neutral'} fill="none"
                                                label={`${count(r.done)} of ${count(r.of)} required competencies competent`}>
                                                {`${r.done}/${r.of}`}
                                            </Dial>
                                            <span className={cx('text-[12px]', r.tone === 'ok' ? 'font-semibold text-ok' : r.tone === 'warn' ? 'text-warn' : 'text-mute')}>{r.words}</span>
                                        </span>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-line-2 px-4 py-3" data-testid="grid-recommend">
                <p className="min-w-0 flex-1 text-[12.5px] text-ink-2" data-testid="grid-ready-words">{readyWords(ready.length, rows.length, paged)}</p>
                {mayRun && ready.length > 0 && (
                    <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === 'recommend'} data-testid="grid-recommend-button" onClick={() => void recommend()}>
                        {`Recommend ${count(ready.length)} for certification`}
                    </ActionButton>
                )}
            </div>

            {last && (
                <div className="flex flex-col gap-1 border-t border-line-2 px-4 py-3" data-testid="grid-signed-line">
                    <p className={HEAD}>What the last cell wrote</p>
                    <SignedLine verb={`${WORD[last.verdict]} · ${last.competency} · ${last.whom} · judged by`} name={by} when={fmt(last.at)} />
                    {last.note && <p data-capture="classified" className="text-[12px] italic text-ink-2">{`“${last.note}”`}</p>}
                </div>
            )}

            {clearing && (
                <Modal open onClose={() => setClearing(null)} size="confirm" tone="danger" title={`Clear ${clearing.title}`}
                    busy={busy === `clear-${clearing.id}`} refusal={clearRefusal}
                    onSubmit={(e) => { e.preventDefault(); void clear(clearing); }}
                    footer={(
                        <>
                            <ActionButton variant="ghost" size="md" className="max-md:min-h-11" disabled={busy === `clear-${clearing.id}`} onClick={() => setClearing(null)}>Keep them</ActionButton>
                            <ActionButton variant="danger" size="md" type="submit" className="max-md:min-h-11" loading={busy === `clear-${clearing.id}`} data-testid="column-clear-confirm">Clear</ActionButton>
                        </>
                    )}>
                    <p className="text-[13px] leading-relaxed text-ink-2">{`${count(clearing.ids.length)} ${clearing.ids.length === 1 ? 'verdict goes' : 'verdicts go'}, with ${clearing.ids.length === 1 ? 'its note' : 'their notes'}.${clearing.own ? ' Yours stays.' : ''}`}</p>
                </Modal>
            )}
        </div>
    );
}
