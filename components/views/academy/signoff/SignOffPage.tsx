import React, { useCallback, useEffect, useState } from 'react';
import { academyErrWords } from '../academyRefusal';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import apiService from '../../../../services/apiService';
import { ActionButton } from '../../../shared/ui';
import { ACADEMY_WORDS, passesPublishChecks, publishCheckFailWords } from '../../../../lib/academy';
import type { AcademySignoff } from '../../../../lib/academyReads';
import { academyCourseLink } from '../../../../lib/academyLinks';
import AsksToJoin from './AsksToJoin';
import { AcademyCard, AcademySkeleton, AcademyUnavailable, PersonChip } from '../learning/learningParts';
import { placeClick, useRecordAct } from '../record/useRecordAct';
import { ReturnDialog } from '../workspace/CourseStateBox';
import { awarderOf, bulkWords, certifyVerb, countWords, issuerWords, landSignoff, refusalsOf, type RecommendedRow } from './signOffModel';

type Read = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: AcademySignoff };

/** The refusal's own words, never its support reference. */
const errWords = academyErrWords;
const NONE = 'px-4 py-3.5 text-[12.5px] text-mute';
const NO_ROWS: RecommendedRow[] = [];
/** A failing check's words open its own line, so they start with a capital. */
const sentence = (w: string) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w);

/**
 * Sign-off: the two decisions only a Learning Manager makes, read from `academy_signoff` where it is drawn. Let into the
 * catalogue: each course in review with its failing checks named, Read it, Publish (only while every check passes, as
 * the server holds) and Return with a note. Put on a record: each recommended learner, Certify and award for an awarder
 * (admin:award:certification), Complete without awarding and who can issue it for anyone else, and "Certify the N
 * selected" through `certify_enrollments_bulk`, each row it refused said in the server's words. Completed, not awarded:
 * Award, for an awarder alone. Each band fails on its own to Unavailable in words; "none" only on a band that was read.
 */
export default function SignOffPage() {
    const [read, setRead] = useState<Read>({ status: 'loading' });
    const [nonce, setNonce] = useState(0);
    useEffect(() => {
        let live = true;
        apiService.getStateSubset('academy_signoff').then(
            (raw: unknown) => {
                if (!live) return;
                const data = landSignoff(raw);
                setRead((r) => (data ? { status: 'ready', data } : r.status === 'ready' ? r : { status: 'error' }));
            },
            () => { if (live) setRead((r) => (r.status === 'ready' ? r : { status: 'error' })); },
        );
        return () => { live = false; };
    }, [nonce]);
    const reload = useCallback(() => setNonce((n) => n + 1), []);
    const { hasPermission, currentUser } = useAuth();

    if (read.status === 'loading') return <AcademyCard title="Sign-off" icon="fa-stamp"><AcademySkeleton rows={4} label="Loading sign-off" /></AcademyCard>;
    if (read.status === 'error') return <AcademyCard title="Sign-off" icon="fa-stamp"><AcademyUnavailable what="sign-off" onRetry={reload} data-testid="signoff-unavailable" /></AcademyCard>;

    const s = read.data;
    const awarder = awarderOf(s, hasPermission('admin:award:certification'));
    const parts = [
        s.curricula.state === 'ok' ? countWords(s.curricula.data.rows.length, 'curriculum', 'curricula', s.curricula.data.meta.saturated) : null,
        s.recommended.state === 'ok' ? countWords(s.recommended.data.rows.length, 'certification', 'certifications', s.recommended.data.meta.saturated) : null,
    ].filter((p): p is string => p !== null);
    return (
        <div className="flex flex-col gap-4" data-testid="signoff-page">
            {parts.length > 0 && (
                <div>
                    <h2 className="text-[19px] font-bold leading-tight text-ink md:text-[21px]" data-testid="signoff-head">{parts.join(', ')}</h2>
                    {s.managers.state === 'ok' && s.managers.data.count > 1 && (
                        <p className="mt-1 text-[12.5px] text-mute" data-testid="signoff-managers">{`You are one of ${s.managers.data.count.toLocaleString('en-GB')} people who can decide either.`}</p>
                    )}
                </div>
            )}
            <Curricula s={s} reload={reload} />
            <PutOnARecord s={s} awarder={awarder} viewerId={currentUser?.id ?? null} reload={reload} />
            {awarder && <NotAwarded s={s} viewerId={currentUser?.id ?? null} reload={reload} />}
            <AsksToJoin />
        </div>
    );
}

function Curricula({ s, reload }: { s: AcademySignoff; reload: () => void }) {
    const { openAcademy } = useNavActions();
    const fmt = useFormatDate();
    const { busy, run } = useRecordAct(reload);
    const [returning, setReturning] = useState<{ courseId: string; title: string } | null>(null);
    const band = s.curricula;
    return (
        <AcademyCard title="Let into the catalogue" icon="fa-book-open" aside={band.state === 'ok' ? countAside(band.data.rows.length, band.data.meta.saturated) : undefined} data-testid="signoff-curricula">
            {band.state !== 'ok'
                ? <AcademyUnavailable what="the courses in review" onRetry={reload} />
                : band.data.rows.length === 0
                    ? <p className={NONE}>No course is waiting to be let in.</p>
                    : (
                        <ul className="divide-y divide-line-2 sf-stagger">
                            {band.data.rows.map((c) => {
                                const passes = passesPublishChecks(c.checks);
                                const open = () => openAcademy(null, { record: { kind: 'course', id: c.courseId, phase: 'build' } });
                                return (
                                    <li key={c.courseId} className="flex flex-col gap-2.5 px-4 py-3.5 md:flex-row md:items-start" data-testid="curriculum-row">
                                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                                            <p className="text-[13.5px] font-semibold text-ink wrap-break-word">{c.title}</p>
                                            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-2">
                                                {c.authors.map((a) => <PersonChip key={a.id} person={a} />)}
                                                <span>{`In review since ${fmt.date(c.submittedAt)}`}</span>
                                            </p>
                                            {passes
                                                ? <p className="text-[12.5px] text-ok" data-testid="curriculum-checks">Every check passes.</p>
                                                : (
                                                    <ul className="flex flex-col gap-0.5 text-[12.5px] text-risk" data-testid="curriculum-checks">
                                                        {c.checks.filter((k) => k.state === 'fail').map((k) => <li key={k.key}>{sentence(publishCheckFailWords(k))}</li>)}
                                                    </ul>
                                                )}
                                        </div>
                                        <div className="flex flex-wrap gap-2 md:justify-end">
                                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" href={academyCourseLink(c.courseId, 'build')} onClick={placeClick(open)}>Read it</ActionButton>
                                            {passes && (
                                                <ActionButton variant="affirm" size="sm" className="max-md:min-h-11" loading={busy === `publish-${c.courseId}`} data-testid="curriculum-publish"
                                                    onClick={() => void run(`publish-${c.courseId}`, 'academy:approve_course', { courseId: c.courseId }, 'Published')}>
                                                    Publish
                                                </ActionButton>
                                            )}
                                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" data-testid="curriculum-return" onClick={() => setReturning({ courseId: c.courseId, title: c.title })}>
                                                Return with a note
                                            </ActionButton>
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
            {returning && (
                <ReturnDialog
                    open
                    title={returning.title}
                    busy={busy === 'return'}
                    onCancel={() => setReturning(null)}
                    onReturn={async (note) => {
                        const done = await run('return', 'academy:reject_course', { courseId: returning.courseId, note }, 'Returned to its authors');
                        if (done) setReturning(null);
                        return done;
                    }}
                />
            )}
        </AcademyCard>
    );
}

/** Nobody awards their own certificate, so the viewer's own row offers completing without the award. */
function PutOnARecord({ s, awarder, viewerId, reload }: { s: AcademySignoff; awarder: boolean; viewerId: number | null; reload: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const fmt = useFormatDate();
    const { busy, run } = useRecordAct(reload);
    const [picked, setPicked] = useState<Set<string>>(() => new Set());
    const [bulkBusy, setBulkBusy] = useState(false);
    const [refusals, setRefusals] = useState<Array<{ enrollmentId: string; name: string; words: string }>>([]);
    const band = s.recommended;
    const rows: RecommendedRow[] = band.state === 'ok' ? band.data.rows : NO_ROWS;
    // A row no longer on the list (certified, or gone) drops out of the selection as the new rows render.
    const [seenRows, setSeenRows] = useState(rows);
    if (seenRows !== rows) {
        setSeenRows(rows);
        const on = new Set(rows.map((r) => r.enrollmentId));
        if ([...picked].some((id) => !on.has(id))) setPicked(new Set([...picked].filter((id) => on.has(id))));
    }
    const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

    const certifyPicked = async () => {
        if (bulkBusy || picked.size === 0) return;
        const ids = rows.filter((r) => picked.has(r.enrollmentId)).map((r) => r.enrollmentId);
        const names = new Map(rows.map((r) => [r.enrollmentId, r.learner.name]));
        setBulkBusy(true);
        try {
            const res = refusalsOf(await rpcAction('academy:certify_enrollments_bulk', { enrollmentIds: ids, award: awarder }));
            if (res) {
                setRefusals(res.refused.map((r) => ({ ...r, name: names.get(r.enrollmentId) ?? 'A learner' })));
                addToast(`${res.completed.toLocaleString('en-GB')} ${awarder ? 'certified' : 'completed'}${res.refused.length > 0 ? ` · ${res.refused.length.toLocaleString('en-GB')} refused` : ''}`, null, '', { variant: res.refused.length > 0 ? 'warning' : 'success' });
            } else {
                setRefusals([]);
                addToast('Sent. The list is read again.', null, '', { variant: 'success' });
            }
            setPicked(new Set());
            reload();
        } catch (err) {
            addToast(errWords(err) ?? "That didn't go through. Try again.", null, '', { variant: 'error' });
        } finally {
            setBulkBusy(false);
        }
    };

    return (
        <AcademyCard title="Put on a record" icon="fa-certificate" aside={band.state === 'ok' ? countAside(rows.length, band.data.meta.saturated) : undefined} data-testid="signoff-recommended">
            {band.state !== 'ok'
                ? <AcademyUnavailable what="the recommendations" onRetry={reload} />
                : rows.length === 0
                    ? <p className={NONE}>Nobody is waiting to be certified.</p>
                    : (
                        <>
                            {picked.size > 0 && (
                                <div className="flex flex-wrap items-center gap-2 border-b border-line-2 px-4 py-2.5" data-testid="bulk-bar">
                                    <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={bulkBusy} data-testid="bulk-certify" onClick={() => void certifyPicked()}>
                                        {bulkWords(picked.size, awarder)}
                                    </ActionButton>
                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setPicked(new Set())}>Clear the selection</ActionButton>
                                </div>
                            )}
                            {refusals.length > 0 && (
                                <div role="status" className="border-b border-line-2 bg-warn/[0.05] px-4 py-3" data-testid="bulk-refusals">
                                    <p className="text-[12.5px] font-semibold text-warn">{`${refusals.length.toLocaleString('en-GB')} not ${awarder ? 'certified' : 'completed'}`}</p>
                                    <ul className="mt-1 flex flex-col gap-0.5 text-[12.5px] text-ink-2">
                                        {refusals.map((r) => <li key={r.enrollmentId} data-testid="bulk-refusal">{`${r.name}: ${r.words}`}</li>)}
                                    </ul>
                                </div>
                            )}
                            <ul className="divide-y divide-line-2 sf-stagger">
                                {rows.map((r) => {
                                    const verb = certifyVerb(r, awarder && r.learner.id !== viewerId);
                                    return (
                                        <li key={r.enrollmentId} className="flex flex-col gap-2.5 px-4 py-3.5 md:flex-row md:items-start" data-testid="recommended-row">
                                            <input type="checkbox" checked={picked.has(r.enrollmentId)} onChange={() => toggle(r.enrollmentId)} aria-label={`Select ${r.learner.name}`}
                                                className="mt-1 h-4 w-4 shrink-0 accent-accent max-md:self-start" />
                                            <div className="flex min-w-0 flex-1 flex-col gap-1">
                                                <p className="flex flex-wrap items-center gap-x-2 text-[13.5px] font-semibold text-ink">
                                                    <PersonChip person={r.learner} />
                                                    <span aria-hidden="true" className="text-faint">→</span>
                                                    <span>{r.certificate?.name ?? r.courseTitle}</span>
                                                </p>
                                                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-2">
                                                    <span>{`${r.courseTitle} · ${r.runTitle} · recommended ${fmt.date(r.recommended.at)}`}</span>
                                                    {r.recommended.by && <><span>by</span><PersonChip person={r.recommended.by} /></>}
                                                </p>
                                                {!awarder && r.certificate && <p className="text-[12px] text-mute" data-testid="issuer-line">{issuerWords(r.certificate.name)}</p>}
                                                {awarder && r.certificate && r.learner.id === viewerId && <p className="text-[12px] text-mute" data-testid="self-award-line">{ACADEMY_WORDS.SELF_AWARD.words}</p>}
                                            </div>
                                            <ActionButton variant={verb.award ? 'affirm' : 'primary'} size="sm" className="self-start max-md:min-h-11" loading={busy === r.enrollmentId} data-testid="recommended-certify"
                                                onClick={() => void run(r.enrollmentId, 'academy:certify_and_complete', { enrollmentId: r.enrollmentId, award: verb.award }, verb.award ? 'Certified and awarded' : 'Completed')}>
                                                {verb.label}
                                            </ActionButton>
                                        </li>
                                    );
                                })}
                            </ul>
                        </>
                    )}
        </AcademyCard>
    );
}

/** A card's count: the rows drawn, "at least" when the read was cut at its cap (never a total it could not count). */
function countAside(n: number, saturated: boolean): string {
    return saturated ? `at least ${n.toLocaleString('en-GB')}` : n.toLocaleString('en-GB');
}

function NotAwarded({ s, viewerId, reload }: { s: AcademySignoff; viewerId: number | null; reload: () => void }) {
    const fmt = useFormatDate();
    const { busy, run } = useRecordAct(reload);
    const band = s.notAwarded;
    return (
        <AcademyCard title="Completed, not awarded" icon="fa-award" aside={band.state === 'ok' ? band.data.rows.length.toLocaleString('en-GB') : undefined} data-testid="signoff-not-awarded">
            {band.state !== 'ok'
                ? <AcademyUnavailable what="the completions not awarded" onRetry={reload} />
                : band.data.rows.length === 0
                    ? <p className={NONE}>Every completion has its certificate.</p>
                    : (
                        <ul className="divide-y divide-line-2 sf-stagger">
                            {band.data.rows.map((r) => (
                                <li key={r.enrollmentId} className="flex flex-col gap-2.5 px-4 py-3.5 md:flex-row md:items-start" data-testid="not-awarded-row">
                                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                                        <p className="flex flex-wrap items-center gap-x-2 text-[13.5px] font-semibold text-ink">
                                            <PersonChip person={r.learner} />
                                            <span aria-hidden="true" className="text-faint">→</span>
                                            <span>{r.certificate.name}</span>
                                        </p>
                                        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-2">
                                            <span>{r.completed ? `${r.courseTitle} · completed ${fmt.date(r.completed.at)}` : r.courseTitle}</span>
                                            {r.completed?.by && <><span>by</span><PersonChip person={r.completed.by} /></>}
                                        </p>
                                    </div>
                                    {/* Someone else awards your own certificate; the row stays, without Award. */}
                                    {r.learner.id !== viewerId && (
                                        <ActionButton variant="affirm" size="sm" className="self-start max-md:min-h-11" loading={busy === r.enrollmentId} data-testid="not-awarded-award"
                                            onClick={() => void run(r.enrollmentId, 'academy:award_completed', { enrollmentId: r.enrollmentId }, 'Awarded')}>
                                            Award
                                        </ActionButton>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
        </AcademyCard>
    );
}
