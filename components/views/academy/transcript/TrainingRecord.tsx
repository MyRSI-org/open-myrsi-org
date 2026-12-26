import React from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { ActionButton, AwardSeal, SectionHead } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { AcademyTranscript, AcademyTranscriptEnrolment } from '../../../../lib/academyReads';
import { academyCourseLink, academyEnrolmentLink } from '../../../../lib/academyLinks';
import { heldWords } from '../learning/learningModel';
import { PersonChip } from '../learning/learningParts';
import { useNow } from '../../../../hooks/useNow';
import { RecordFrame, RecordState } from '../record/recordParts';
import type { AcademyRecordRead } from '../record/useAcademyRecord';
import { placeClick } from '../record/useRecordAct';
import { enrolmentLines, enrolmentStatusWords, notAssessed, type RecordLine } from './trainingRecordModel';
import { useTrainingRecord } from './useTrainingRecord';
import AnnounceCertificate from './AnnounceCertificate';
import { awardKey, useLandingKey } from './certificateLands';

/**
 * The training record: a document. The member, their certificates with who issued each and when (and "Needs review" or
 * "Review due" from the server's currency), each withdrawn certificate's line as the reader sent it, and per enrolment its
 * attributed lines (attendance, each verdict, the recommendation, the award). It reads `academy_transcript` and nothing
 * else, and the reader decides who opens it (the member; a Learning Manager; an instructor of a run the member is on; the
 * service-file readers), so anyone else gets the ONE 404's words. Attendance shows only where the reader sent it. Print /
 * PDF prints the document alone (index.css, `[data-print-document]`).
 */

/** The record as it lands: Loading, the ONE 404's words, Unavailable with Try again, or the document. */
export function TrainingRecordBody({ read, reload, own = false, againFailed = false }: { read: AcademyRecordRead<AcademyTranscript>; reload: () => void; own?: boolean; againFailed?: boolean }) {
    if (read.status !== 'ready') return <RecordState state={read.status} what="the training record" onRetry={reload} />;
    return (
        <>
            {againFailed && <p role="status" className="mb-3 text-[12.5px] text-warn" data-testid="record-again-failed">{"Couldn't read this page again. What you see may be out of date."}</p>}
            <TrainingRecordDocument record={read.record} own={own} reload={reload} />
        </>
    );
}

/**
 * The training record on its own, outside the Academy (me › Learning, the member's own). `own`: the reader is the member,
 * so each enrolment opens in the player, as the v15 My learning's rows did (never printed).
 */
export function TrainingRecordOf({ memberId, own = false }: { memberId: number; own?: boolean }) {
    const { read, reload, againFailed } = useTrainingRecord(String(memberId));
    return <TrainingRecordBody read={read} reload={reload} own={own} againFailed={againFailed} />;
}

/** The training record as a record page in the Academy (`?view=academy&member=<id>`): the kit PageBar, crumbs only. */
export default function TrainingRecordPage({ id }: { id: string }) {
    const { hasPermission, currentUser } = useAuth();
    const { openAcademy } = useNavActions();
    const { read, reload, againFailed } = useTrainingRecord(id);
    const name = read.status === 'ready' ? read.record.member.name : 'Training record';
    // Records is a Learning Manager's page; anyone else the reader admits has no way back to it.
    const first = hasPermission('academy:manage') ? { label: 'Records', onClick: () => openAcademy('records') } : { label: 'Training record' };
    return (
        <RecordFrame crumbs={[first, { label: name }]} data-testid="training-record-page" busy={read.status === 'loading'} againFailed={read.status === 'ready' && againFailed}>
            <div className="mx-auto w-full max-w-[860px]">
                {/* The member's own record (the server's member, never the address alone): each enrolment opens in the player. */}
                <TrainingRecordBody read={read} reload={reload} own={read.status === 'ready' && currentUser?.id !== undefined && read.record.member.id === currentUser.id} />
            </div>
        </RecordFrame>
    );
}

/**
 * Signature touch 07 — a certificate lands: on the member's own record, a certificate newly awarded to them opens on the kit
 * AwardSeal's moment, once (certificateLands.ts decides which and marks it shown as it lands). Announce it is offered only
 * where the reader sent the line's `announcedAt` (the member may announce), as on the line itself; else no act. Not printed.
 * The member's file lands it too (its Awards tab, from the training record read it already makes), with `onOpenRecord`:
 * Open your training record, passed only where the viewer can open it. Either screen marks it, so it lands once.
 */
export function CertificateLands({ record, landingKey, reload, onOpenRecord }: { record: AcademyTranscript; landingKey: string | null; reload?: () => void; onOpenRecord?: () => void }) {
    const fmt = useFormatDate();
    const landing = landingKey === null ? null : record.certificates.find((c) => awardKey(c) === landingKey) ?? null;
    if (!landing) return null;
    const announce = landing.announcedAt !== undefined
        ? <AnnounceCertificate certificationId={landing.certificate.id} name={landing.certificate.name} announcedAt={landing.announcedAt} onAnnounced={reload} />
        : null;
    const open = onOpenRecord
        ? <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onOpenRecord} data-testid="certificate-lands-open">Open your training record</ActionButton>
        : null;
    return (
        <div data-testid="certificate-lands" data-print-hide="" className="rounded-[11px] border border-accent/30 bg-accent/5 px-4 py-5">
            <AwardSeal
                moment
                fresh
                name={landing.certificate.name}
                issuer={landing.awardedBy ? <PersonChip person={landing.awardedBy} /> : undefined}
                when={fmt.date(landing.awardedAt)}
                actions={announce || open ? <>{announce}{open}</> : undefined}
            />
        </div>
    );
}

/**
 * `landingKey`: the certificate a screen around the document already lands (the Awards tab), so the document lands no second
 * moment and draws no second Announce it on that line; absent, the member's own document decides and lands its own.
 */
export function TrainingRecordDocument({ record, own = false, reload, landingKey }: { record: AcademyTranscript; own?: boolean; reload?: () => void; landingKey?: string | null }) {
    const fmt = useFormatDate();
    const ownKey = useLandingKey(own && landingKey === undefined ? record : null);
    const landing = landingKey !== undefined ? landingKey : ownKey;
    const now = useNow(60_000).getTime();
    const print =() => { try { window.print(); } catch { /* a browser without print: nothing to do */ } };
    return (
        <article
            aria-labelledby="training-record-head"
            data-print-document=""
            data-testid="training-record"
            className="min-w-0 overflow-hidden rounded-[11px] border border-line bg-panel"
        >
            <div className="flex items-center gap-2.5 border-b border-line-2 px-4 py-3">
                <i className="fa-solid fa-id-card text-[11px] text-accent" aria-hidden="true" />
                <h2 id="training-record-head" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.16em] text-accent">Training record</h2>
                <span className="flex-1" />
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" data-print-hide="" data-testid="training-record-print"
                    icon={<i className="fa-solid fa-print" aria-hidden="true" />} onClick={print}>
                    Print / PDF
                </ActionButton>
            </div>

            <div className="flex flex-col gap-5 px-4 py-4 md:px-5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <PersonChip person={record.member} className="text-[15px] font-semibold" />
                    {!record.attendanceEverywhere && (
                        <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-mute" data-testid="training-record-attendance-scope">Attendance on your runs only</span>
                    )}
                </div>

                {own && landingKey === undefined && <CertificateLands record={record} landingKey={ownKey} reload={reload} />}
                <section className="flex flex-col gap-2" data-testid="training-record-certificates">
                    <SectionHead as="h3" rule title="Certificates" count={record.certificates.length} />
                    {record.certificates.length === 0
                        ? <p className="text-[12.5px] text-mute">No certificates held.</p>
                        : (
                            <ul className="flex flex-col divide-y divide-line-2">
                                {record.certificates.map((c) => {
                                    const held = heldWords(c, fmt.prefs.timezone ?? undefined, now);
                                    return (
                                        <li key={c.certificate.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2" data-testid="training-record-certificate">
                                            <i className="fa-solid fa-award text-[11px] text-accent" aria-hidden="true" />
                                            <span className="min-w-40 flex-1 text-[13px] font-semibold text-ink wrap-break-word">{c.certificate.name}</span>
                                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-2">
                                                <span className="font-mono text-[11px] tabular-nums">{fmt.date(c.awardedAt)}</span>
                                                {c.awardedBy && <PersonChip person={c.awardedBy} />}
                                                {c.currency !== 'no_interval' && c.currency !== 'current' && (
                                                    <span className={cx('font-mono text-[11px]', held.tone === 'warn' ? 'text-warn' : 'text-ok')} data-testid="training-record-currency">{held.words}</span>
                                                )}
                                            </span>
                                            {/* The landing certificate's Announce it is the moment's, never a second one here. */}
                                            {c.announcedAt !== undefined && awardKey(c) !== landing && (
                                                <AnnounceCertificate certificationId={c.certificate.id} name={c.certificate.name} announcedAt={c.announcedAt} onAnnounced={reload} />
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                </section>

                {record.withdrawnCertificates.length > 0 && (
                    <section className="flex flex-col gap-2" data-testid="training-record-withdrawn">
                        <SectionHead as="h3" rule title="Withdrawn" count={record.withdrawnCertificates.length} />
                        <ul className="flex flex-col divide-y divide-line-2">
                            {record.withdrawnCertificates.map((w) => (
                                <li key={`${w.at}/${w.name}/${w.by?.id ?? ''}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2" data-testid="training-record-withdrawn-line">
                                    <i className="fa-solid fa-ban text-[11px] text-mute" aria-hidden="true" />
                                    <span className="min-w-40 flex-1 text-[13px] text-ink-2 wrap-break-word">{w.name || 'A certificate'}</span>
                                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-mute">
                                        <span className="font-mono text-[11px] tabular-nums">{`Withdrawn ${fmt.date(w.at)}`}</span>
                                        {w.by && <PersonChip person={w.by} />}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                <section className="flex flex-col gap-3" data-testid="training-record-enrolments">
                    <SectionHead as="h3" rule title="Courses" count={record.enrolments.length} />
                    {record.enrolments.length === 0
                        ? <p className="text-[12.5px] text-mute">No courses taken.</p>
                        : record.enrolments.map((e) => <EnrolmentBlock key={e.enrollmentId} e={e} own={own} />)}
                </section>
            </div>
        </article>
    );
}

function EnrolmentBlock({ e, own }: { e: AcademyTranscriptEnrolment; own: boolean }) {
    const fmt = useFormatDate();
    const { openAcademy } = useNavActions();
    // A self-paced course's run has no night to mark: its empty mark is no line.
    const lines = enrolmentLines(e).filter((l) => !(l.kind === 'attendance' && e.isImplicit && e.attendance?.mark == null));
    const open = notAssessed(e);
    return (
        <div className="rounded-[9px] border border-line-2 px-3.5 py-3 break-inside-avoid" data-testid="training-record-enrolment" data-status={e.status}>
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                <a href={academyCourseLink(e.courseId)} onClick={placeClick(() => openAcademy(null, { record: { kind: 'course', id: e.courseId } }))}
                    className="min-w-0 text-[13.5px] font-semibold text-ink wrap-break-word hover:text-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line">
                    {e.courseTitle}
                </a>
                {!e.isImplicit && <span className="text-[12px] text-mute">{e.runTitle}</span>}
                <span className={cx('ml-auto font-mono text-[10.5px] uppercase tracking-[0.1em]', e.status === 'withdrawn' ? 'text-mute' : 'text-ink-2')}>
                    {`${enrolmentStatusWords(e.status)} · from ${fmt.date(e.enrolledAt)}`}
                </span>
                {own && (
                    <a href={academyEnrolmentLink(e.enrollmentId)} onClick={placeClick(() => openAcademy(null, { record: { kind: 'enrolment', id: e.enrollmentId } }))}
                        data-print-hide="" data-testid="training-record-open" aria-label={`Open ${e.courseTitle}`}
                        className="inline-flex min-h-8 items-center font-mono text-[10.5px] font-semibold uppercase tracking-[0.1em] text-accent hover:text-accent-hover max-md:min-h-11 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line">
                        Open
                    </a>
                )}
            </div>
            {lines.length > 0 && (
                <ol className="mt-2.5 flex flex-col gap-2.5 border-l border-line-2 pl-3">
                    {lines.map((l) => <Line key={l.key} l={l} />)}
                </ol>
            )}
            {open.length > 0 && (
                <p className="mt-2 text-[12px] text-mute" data-testid="training-record-not-assessed">{`Not assessed yet: ${open.map((v) => v.title).join(', ')}`}</p>
            )}
        </div>
    );
}

function Line({ l }: { l: RecordLine }) {
    const fmt = useFormatDate();
    return (
        <li className="flex flex-col gap-0.5" data-testid="training-record-line" data-kind={l.kind}>
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-faint">{l.at ? `${fmt.date(l.at)} · ${l.label}` : l.label}</span>
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] leading-snug text-ink-2">
                <span className={l.kind === 'withdrawn' ? 'text-mute' : 'text-ink'}>{l.words}</span>
                {l.by && <PersonChip person={l.by} />}
            </span>
            {l.note && <q data-capture="classified" className="text-[12px] italic leading-relaxed text-ink-2 wrap-break-word">{l.note}</q>}
            {l.beforeNotes && <span className="text-[11.5px] text-faint">Assessed before notes were kept.</span>}
        </li>
    );
}
