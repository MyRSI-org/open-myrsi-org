import React, { useCallback, useEffect, useRef, useState } from 'react';
import { academyErrWords } from '../academyRefusal';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNow } from '../../../../hooks/useNow';
import apiService from '../../../../services/apiService';
import { ActionButton, Field, FigureCard, FilterBar, Modal, Pager, Segmented, TextInput, useCursorPages } from '../../../shared/ui';
import MemberPickEmpty from '../../../shared/MemberPickEmpty';
import { cx } from '../../../shared/ui/surface/cx';
import type { AcademyDueState, AcademyRecords, AcademyRecordsSide, AcademyRemedy } from '../../../../lib/academyReads';
import { academyCourseLink, trainingRecordLink } from '../../../../lib/academyLinks';
import { currencyCsv, dueCsv, holdersCsv, holdingCsv, lackingCsv, workingCsv } from '../../../../lib/academyCsv';
import { csvFilename, downloadCsv } from '../../../../lib/csv';
import { mayActOnOwnRecord } from '../../../../lib/ownRecord';
import { AcademyCard, AcademySkeleton, AcademyUnavailable, PersonChip } from '../learning/learningParts';
import { placeClick, useRecordAct } from '../record/useRecordAct';
import { teacherCandidates } from '../workspace/buildModel';
import {
    DUE_STATE_WORDS, certifiedDeltaWords, currencyWords, dueTile, hasSeat, holdsWords, isDueState, landRecords, okOrThrow, oldestWords, recordsQuery,
    reviewState, showRate, type CurrencyBand, type DueRow, type HoldersBand, type HoldingRow, type LackingRow, type RemediesBand, type WorkingBand,
} from './recordsModel';

type Read = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: AcademyRecords };

const NONE = 'px-4 py-3.5 text-[12.5px] text-mute';
const TONE = { risk: 'text-risk', warn: 'text-warn', mute: 'text-mute', ok: 'text-ok' } as const;
const PICK_CAP = 20;

/**
 * Records: three answers on one page, read-only. Each band reads from `academy_records` and fails on its own to
 * Unavailable in words, never a 0 or a confident empty; each has its CSV through lib/academyCsv.ts (the shared writer
 * that defuses formulas). No member is given a rate anywhere.
 *   1. Who is missing what: each certificate's holders of the members; pick one and the page of who lacks it (a Unit
 *      facet, the kit Pager on the reader's cursor), each with their meets for the course that awards it and whether
 *      they hold a position that asks for it, Add to intake (the course's next open intake, academy:instruct) and their
 *      training record; or the page of who holds it, each with when and by whom (v15's Certification Holders).
 *   2. Whose certificate is going stale: each certificate with a refresh interval (In 18d · In 2m · Lapsed); Review opens
 *      its holders by due date, with "Still holds it" for an awarder (admin:award:certification); Open refresher opens
 *      the course that awards it.
 *   3. Is the Academy working: four FigureCards of the reader's exact counts.
 * And a training record for any member (the v15 Reporting tab's member transcript keeps its place here). The verbs ride
 * on the read's `remedies` (the Openings remedy); a remedy not read is a verb not offered, never a band refused.
 */
export default function RecordsPage() {
    const [read, setRead] = useState<Read>({ status: 'loading' });
    const [nonce, setNonce] = useState(0);
    // A read again (Try again on a band, or after a write) that failed behind a shown page is said, never silent.
    const [againFailed, setAgainFailed] = useState(false);
    useEffect(() => {
        let live = true;
        apiService.getStateSubset(recordsQuery()).then(
            (raw: unknown) => {
                if (!live) return;
                const data = landRecords(raw);
                setRead((r) => (data ? { status: 'ready', data } : r.status === 'ready' ? r : { status: 'error' }));
                setAgainFailed(data === null);
            },
            () => {
                if (!live) return;
                setRead((r) => (r.status === 'ready' ? r : { status: 'error' }));
                setAgainFailed(true);
            },
        );
        return () => { live = false; };
    }, [nonce]);
    const reload = useCallback(() => setNonce((k) => k + 1), []);

    return (
        <div className="flex flex-col gap-4" data-testid="records-page">
            <p className="text-[12.5px] text-mute" data-testid="records-readonly">Read-only. Nothing here changes a record.</p>
            {read.status === 'loading' && (
                <AcademyCard title="Records" icon="fa-folder-open"><AcademySkeleton rows={5} label="Loading records" /></AcademyCard>
            )}
            {read.status === 'error' && (
                <AcademyCard title="Records" icon="fa-folder-open"><AcademyUnavailable what="the records" onRetry={reload} data-testid="records-unavailable" /></AcademyCard>
            )}
            {read.status === 'ready' && againFailed && (
                <p role="status" className="text-[12.5px] text-warn" data-testid="records-again-failed">{"Couldn't read the records again. What you see may be out of date."}</p>
            )}
            {read.status === 'ready' && (
                <>
                    <MissingBand band={read.data.holders} remedies={remediesOf(read.data)} reload={reload} />
                    <StaleBand band={read.data.currency} remedies={remediesOf(read.data)} reload={reload} />
                    <WorkingBandCard band={read.data.working} reload={reload} />
                </>
            )}
            <OpenARecord />
        </div>
    );
}

/** The remedies the read sent, by certificate id; none when they could not be read (its verbs are then not offered). */
const remediesOf = (data: AcademyRecords): RemediesBand => (data.remedies?.state === 'ok' ? data.remedies.data : {});

/** A band's CSV, the reader's rows through lib/academyCsv.ts; drawn only beside rows that were read. */
function CsvButton({ name, make, label }: { name: string; make: () => string; label: string }) {
    return (
        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-label={label} data-testid="records-csv"
            icon={<i className="fa-solid fa-file-csv" aria-hidden="true" />} onClick={() => downloadCsv(csvFilename(name), make())}>
            CSV
        </ActionButton>
    );
}

/** A member's training record (the reader decides who opens it; a Learning Manager reads anyone's). */
function RecordLink({ memberId, name }: { memberId: number; name: string }) {
    const { openAcademy } = useNavActions();
    return (
        <a href={trainingRecordLink(memberId)} onClick={placeClick(() => openAcademy(null, { record: { kind: 'member', id: String(memberId) } }))}
            aria-label={`Training record of ${name}`} data-testid="records-training-record"
            className="whitespace-nowrap text-[12px] font-semibold text-accent hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line max-md:inline-flex max-md:min-h-11 max-md:items-center">
            Training record
        </a>
    );
}

// ── Band 1: who is missing what ──────────────────────────────────────────────────────────────────────────────────

function MissingBand({ band, remedies, reload }: { band: AcademyRecords['holders']; remedies: RemediesBand; reload: () => void }) {
    const [cert, setCert] = useState<number | null>(null);
    const [unit, setUnit] = useState<number | null>(null);
    const [side, setSide] = useState<AcademyRecordsSide>('lacks');
    const holders = band.state === 'ok' ? band.data : null;
    const picked = holders?.rows.find((r) => r.certificate.id === cert) ?? null;
    return (
        <AcademyCard title="Who is missing what" icon="fa-user-slash" data-testid="records-missing"
            aside={holders && holders.rows.length > 0 ? <CsvButton name="academy-holders" label="Download who holds what as CSV" make={() => holdersCsv(holders)} /> : undefined}>
            {!holders
                ? <AcademyUnavailable what="who holds what" onRetry={reload} data-testid="records-missing-unavailable" />
                : holders.rows.length === 0
                    ? <p className={NONE} data-testid="records-missing-none">No certificates yet.</p>
                    : (
                        <MissingBody holders={holders} cert={cert} unit={unit} side={side} picked={picked} remedies={remedies} reload={reload}
                            onCert={(id, s = 'lacks') => { setCert(id); setUnit(null); setSide(s); }} onUnit={setUnit} onSide={setSide} />
                    )}
        </AcademyCard>
    );
}

const SIDE_OPTIONS = [
    { value: 'lacks', label: 'Who lacks it' },
    { value: 'holds', label: 'Who holds it' },
] as const;

function MissingBody({ holders, cert, unit, side, picked, remedies, reload, onCert, onUnit, onSide }: {
    holders: HoldersBand; cert: number | null; unit: number | null; side: AcademyRecordsSide; picked: HoldersBand['rows'][number] | null;
    remedies: RemediesBand; reload: () => void;
    onCert: (id: number | null, side?: AcademyRecordsSide) => void; onUnit: (id: number | null) => void; onSide: (s: AcademyRecordsSide) => void;
}) {
    const { units = [] } = useData();
    return (
        <div className="flex flex-col">
            <div className="border-b border-line-2 px-4 py-3">
                <FilterBar
                    label="Who is missing what"
                    view={picked !== null ? (
                        <Segmented label="Which members" size="sm" options={SIDE_OPTIONS} value={side}
                            onChange={(v) => { if (v === 'lacks' || v === 'holds') onSide(v); }} />
                    ) : undefined}
                    facets={[
                        {
                            key: 'cert', name: 'Certificate', icon: 'fa-award', value: cert,
                            options: holders.rows.map((r) => ({ value: r.certificate.id, label: r.certificate.name })),
                            onChange: (v: string | number | null) => onCert(typeof v === 'number' ? v : null, side),
                        },
                        ...(cert !== null && units.length > 0 ? [{
                            key: 'unit', name: 'Unit', icon: 'fa-sitemap', value: unit,
                            options: units.map((u) => ({ value: u.id, label: u.name })),
                            onChange: (v: string | number | null) => onUnit(typeof v === 'number' ? v : null),
                        }] : []),
                    ]}
                    onClearAll={() => onCert(null)}
                />
            </div>
            {picked === null
                ? (
                    <ul className="divide-y divide-line-2 sf-stagger" data-testid="records-holders">
                        {holders.rows.map((r) => (
                            <li key={r.certificate.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3" data-testid="records-holders-row">
                                <i className="fa-solid fa-award text-[11px] text-accent" aria-hidden="true" />
                                <span className="min-w-0 flex-1 text-[13px] font-semibold text-ink wrap-break-word">{r.certificate.name}</span>
                                <span className="font-mono text-[11.5px] tabular-nums text-ink-2">{holdsWords(r.holders, holders.of)}</span>
                                {r.holders > 0 && (
                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => onCert(r.certificate.id, 'holds')}
                                        aria-label={`Who holds ${r.certificate.name}`}>
                                        Who holds it
                                    </ActionButton>
                                )}
                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => onCert(r.certificate.id, 'lacks')}
                                    aria-label={`Who lacks ${r.certificate.name}`}>
                                    Who lacks it
                                </ActionButton>
                            </li>
                        ))}
                    </ul>
                )
                : side === 'holds'
                    ? <HoldingList key={`holds/${picked.certificate.id}/${unit ?? ''}`} cert={picked} of={holders.of} unit={unit} />
                    : <LackingList key={`lacks/${picked.certificate.id}/${unit ?? ''}`} cert={picked} of={holders.of} unit={unit} remedy={remedies[String(picked.certificate.id)] ?? null} reload={reload} />}
        </div>
    );
}

/** The course that awards it and its next intake, the line Add to intake rests on; nothing when no published course awards it. */
function IntakeLine({ remedy }: { remedy: AcademyRemedy | null }) {
    const fmt = useFormatDate();
    const { openAcademy } = useNavActions();
    if (!remedy) return null;
    const intake = remedy.nextIntake;
    return (
        <p className="flex flex-wrap items-center gap-x-1.5 px-4 pt-2.5 text-[12px] text-mute" data-testid="records-intake">
            <a href={academyCourseLink(remedy.courseId)} onClick={placeClick(() => openAcademy(null, { record: { kind: 'course', id: remedy.courseId } }))}
                className="font-semibold text-accent hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line max-md:inline-flex max-md:min-h-11 max-md:items-center">
                {remedy.courseTitle}
            </a>
            <span>
                {intake === null
                    ? 'no intake open yet'
                    : [`next intake ${intake.title}`, intake.startsAt ? fmt.date(intake.startsAt) : null, !hasSeat(intake) ? 'full' : null].filter(Boolean).join(' · ')}
            </span>
        </p>
    );
}

function LackingList({ cert, of, unit, remedy, reload }: { cert: HoldersBand['rows'][number]; of: number; unit: number | null; remedy: AcademyRemedy | null; reload: () => void }) {
    const { units = [], rpcAction } = useData();
    const { hasPermission } = useAuth();
    const { addToast } = useNotification();
    const headRef = useRef<HTMLHeadingElement>(null);
    const id = cert.certificate.id;
    const load = useCallback(async (cursor: string | null) => {
        const r = landRecords(await apiService.getStateSubset(recordsQuery({ cert: id, unit, lackingAfter: cursor })));
        const page = okOrThrow(r?.lacking, 'who lacks it');
        return { rows: page.rows, next: page.next };
    }, [id, unit]);
    const pages = useCursorPages<LackingRow, string>(load, `${id}/${unit ?? ''}`);
    const unitName = (u: number | null) => (u === null ? null : units.find((x) => x.id === u)?.name ?? null);
    const rows = pages.rows;
    // Add to intake: the course's next open intake with a seat, for whoever may put a member on a run (academy:instruct;
    // the server decides, academy:assign_students). Hidden, never greyed, for anyone else or when there is no such intake.
    const intake = remedy?.nextIntake && hasSeat(remedy.nextIntake) && hasPermission('academy:instruct') ? remedy.nextIntake : null;
    const [busy, setBusy] = useState<number | null>(null);
    const [added, setAdded] = useState<ReadonlySet<number>>(() => new Set());
    const add = async (memberId: number) => {
        if (!intake || busy !== null) return;
        setBusy(memberId);
        try {
            const n: unknown = await rpcAction('academy:assign_students', { sessionId: intake.sessionId, studentIds: [memberId] });
            addToast(n === 0 ? `Already on ${intake.title}.` : `Added to ${intake.title}.`, null, '', { variant: 'success' });
            setAdded((s) => new Set(s).add(memberId));
            reload();
        } catch (err) {
            addToast(academyErrWords(err) ?? "That didn't go through. Try again.", null, '', { variant: 'error' });
        } finally {
            setBusy(null);
        }
    };
    return (
        <section aria-labelledby="records-lacking-head" className="flex flex-col" data-testid="records-lacking">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line-2 px-4 py-2.5">
                <h3 id="records-lacking-head" ref={headRef} tabIndex={-1} className="text-[13px] font-semibold text-ink">{`Who lacks ${cert.certificate.name}`}</h3>
                <span className="font-mono text-[11.5px] tabular-nums text-mute">{holdsWords(cert.holders, of)}</span>
                <span className="flex-1" />
                {pages.readRows.length > 0 && (
                    <CsvButton name={`academy-lacking-${cert.certificate.name}`} label={`Download who lacks ${cert.certificate.name} as CSV`}
                        make={() => lackingCsv({ certificationId: id, rows: [...pages.readRows], meta: { cap: 0, returned: pages.readRows.length, saturated: false, oldestIncludedAt: null }, next: null }, cert.certificate.name)} />
                )}
            </div>
            <IntakeLine remedy={remedy} />
            {pages.status === 'error' && rows.length === 0 && <AcademyUnavailable what="who lacks it" onRetry={pages.retry} data-testid="records-lacking-unavailable" />}
            {pages.status === 'loading' && rows.length === 0 && <AcademySkeleton rows={4} label="Loading who lacks it" />}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className={NONE} data-testid="records-lacking-none">{unit === null ? 'Every member holds it.' : 'Everyone in this unit holds it.'}</p>
            )}
            {rows.length > 0 && (
                <ul key={pages.page} className="divide-y divide-line-2 sf-stagger animate-rise">
                    {rows.map((r) => (
                        <li key={r.member.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3" data-testid="records-lacking-row">
                            <div className="flex min-w-40 flex-1 flex-col gap-0.5">
                                <PersonChip person={r.member} />
                                <span className="text-[11.5px] leading-snug text-mute">
                                    {[
                                        unitName(r.unitId),
                                        r.meets ? `meets ${r.meets.met.toLocaleString('en-GB')} of ${r.meets.of.toLocaleString('en-GB')} for the course that awards it` : null,
                                    ].filter(Boolean).join(' · ')}
                                    {r.asksPosition && <span className="text-warn">{`${unitName(r.unitId) || r.meets ? ' · ' : ''}holds a position that asks for it`}</span>}
                                </span>
                            </div>
                            <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1.5">
                                {intake && (added.has(r.member.id)
                                    ? <span role="status" className="text-[12px] font-semibold text-ok" data-testid="records-added">{`On ${intake.title}`}</span>
                                    : (
                                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === r.member.id} data-testid="records-add-to-intake"
                                            aria-label={`Add ${r.member.name} to ${intake.title}`} onClick={() => void add(r.member.id)}>
                                            Add to intake
                                        </ActionButton>
                                    ))}
                                <RecordLink memberId={r.member.id} name={r.member.name} />
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {pages.status === 'error' && rows.length > 0 && <AcademyUnavailable what="the next page" onRetry={pages.retry} />}
            {(rows.length > 0 || pages.page > 1) && (
                <Pager docked page={pages.page} pages={null} hasNext={pages.hasOlder} busy={pages.status === 'loading'} noun="members" nounOne="member" words="pages"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())} focusRef={headRef} label="Who lacks it pages" className="border-t border-line-2" />
            )}
        </section>
    );
}

/** Who holds the certificate: the members band 1 counts, each with when it was awarded and by whom (v15's Certification Holders). */
function HoldingList({ cert, of, unit }: { cert: HoldersBand['rows'][number]; of: number; unit: number | null }) {
    const { units = [] } = useData();
    const fmt = useFormatDate();
    const headRef = useRef<HTMLHeadingElement>(null);
    const id = cert.certificate.id;
    const load = useCallback(async (cursor: string | null) => {
        const r = landRecords(await apiService.getStateSubset(recordsQuery({ cert: id, unit, side: 'holds', holdersAfter: cursor })));
        const page = okOrThrow(r?.holding, 'who holds it');
        return { rows: page.rows, next: page.next };
    }, [id, unit]);
    const pages = useCursorPages<HoldingRow, string>(load, `${id}/${unit ?? ''}`);
    const unitName = (u: number | null) => (u === null ? null : units.find((x) => x.id === u)?.name ?? null);
    const rows = pages.rows;
    return (
        <section aria-labelledby="records-holding-head" className="flex flex-col" data-testid="records-holding">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line-2 px-4 py-2.5">
                <h3 id="records-holding-head" ref={headRef} tabIndex={-1} className="text-[13px] font-semibold text-ink">{`Who holds ${cert.certificate.name}`}</h3>
                <span className="font-mono text-[11.5px] tabular-nums text-mute">{holdsWords(cert.holders, of)}</span>
                <span className="flex-1" />
                {pages.readRows.length > 0 && (
                    <CsvButton name={`academy-holding-${cert.certificate.name}`} label={`Download who holds ${cert.certificate.name} as CSV`}
                        make={() => holdingCsv(pages.readRows, cert.certificate.name)} />
                )}
            </div>
            {pages.status === 'error' && rows.length === 0 && <AcademyUnavailable what="who holds it" onRetry={pages.retry} data-testid="records-holding-unavailable" />}
            {pages.status === 'loading' && rows.length === 0 && <AcademySkeleton rows={4} label="Loading who holds it" />}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className={NONE} data-testid="records-holding-none">{unit === null ? 'Nobody holds it.' : 'Nobody in this unit holds it.'}</p>
            )}
            {rows.length > 0 && (
                <ul key={pages.page} className="divide-y divide-line-2 sf-stagger animate-rise">
                    {rows.map((r) => (
                        <li key={r.member.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3" data-testid="records-holding-row">
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <PersonChip person={r.member} />
                                <span className="text-[11.5px] leading-snug text-mute">
                                    {[
                                        unitName(r.unitId),
                                        r.awardedAt ? `awarded ${fmt.date(r.awardedAt)}` : null,
                                        r.awardedBy ? `by ${r.awardedBy.name}` : null,
                                    ].filter(Boolean).join(' · ')}
                                </span>
                            </div>
                            <RecordLink memberId={r.member.id} name={r.member.name} />
                        </li>
                    ))}
                </ul>
            )}
            {pages.status === 'error' && rows.length > 0 && <AcademyUnavailable what="the next page" onRetry={pages.retry} />}
            {(rows.length > 0 || pages.page > 1) && (
                <Pager docked page={pages.page} pages={null} hasNext={pages.hasOlder} busy={pages.status === 'loading'} noun="members" nounOne="member" words="pages"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())} focusRef={headRef} label="Who holds it pages" className="border-t border-line-2" />
            )}
        </section>
    );
}

// ── Band 2: whose certificate is going stale ─────────────────────────────────────────────────────────────────────

function StaleBand({ band, remedies, reload }: { band: AcademyRecords['currency']; remedies: RemediesBand; reload: () => void }) {
    const fmt = useFormatDate();
    const { openAcademy } = useNavActions();
    const [review, setReview] = useState<{ row: CurrencyBand[number]; state: AcademyDueState } | null>(null);
    const rows = band.state === 'ok' ? band.data : null;
    const now = useNow(60_000).getTime();
    return (
        <AcademyCard title="Whose certificate is going stale" icon="fa-hourglass-end" data-testid="records-stale"
            aside={rows && rows.length > 0 ? <CsvButton name="academy-currency" label="Download whose certificate is going stale as CSV" make={() => currencyCsv(rows)} /> : undefined}>
            {!rows
                ? <AcademyUnavailable what="whose certificate is going stale" onRetry={reload} data-testid="records-stale-unavailable" />
                : rows.length === 0
                    ? <p className={NONE} data-testid="records-stale-none">No certificate has a refresh interval.</p>
                    : (
                        <ul className="flex flex-col gap-2 px-4 py-3 sf-stagger" data-testid="records-currency">
                            {rows.map((r) => {
                                const tile = dueTile(r, now);
                                const refresher = remedies[String(r.certificate.id)] ?? null;
                                return (
                                    <li key={r.certificate.id} data-testid="records-currency-row"
                                        className={cx('flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border px-3 py-2.5', tile.tone === 'risk' ? 'border-risk/30 bg-risk/5' : 'border-line bg-panel-2')}>
                                        <span className={cx('w-16 shrink-0 font-mono text-[11px] uppercase tabular-nums', TONE[tile.tone])} data-testid="records-currency-tile">{tile.words}</span>
                                        <span className="flex min-w-40 flex-1 flex-col gap-0.5">
                                            <span className="text-[13px] font-semibold text-ink wrap-break-word">{r.certificate.name}</span>
                                            <span className="text-[11.5px] text-mute">
                                                {currencyWords(r)}
                                                {r.earliestDue && r.lapsed === 0 ? ` · first due ${fmt.date(r.earliestDue)}` : ''}
                                            </span>
                                        </span>
                                        <span className="ml-auto flex flex-wrap items-center gap-2">
                                            {refresher && (
                                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" data-testid="records-open-refresher"
                                                    href={academyCourseLink(refresher.courseId)} aria-label={`Open the refresher for ${r.certificate.name}: ${refresher.courseTitle}`}
                                                    onClick={placeClick(() => openAcademy(null, { record: { kind: 'course', id: refresher.courseId } }))}>
                                                    Open refresher
                                                </ActionButton>
                                            )}
                                            {r.holders > 0 && (
                                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-label={`Review ${r.certificate.name}`}
                                                    onClick={() => setReview({ row: r, state: reviewState(r) })}>
                                                    Review
                                                </ActionButton>
                                            )}
                                        </span>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
            {review && (
                <DueDialog row={review.row} state={review.state} onState={(s) => setReview((v) => (v ? { ...v, state: s } : v))}
                    onClose={() => setReview(null)} onReviewed={reload} />
            )}
        </AcademyCard>
    );
}

const DUE_OPTIONS = [
    { value: 'due', label: DUE_STATE_WORDS.due },
    { value: 'lapsed', label: DUE_STATE_WORDS.lapsed },
    { value: 'all', label: DUE_STATE_WORDS.all },
] as const;

/** Review: a certificate's holders by due date (`academy_records&cert=&due=`), "Still holds it" for an awarder. */
function DueDialog({ row, state, onState, onClose, onReviewed }: {
    row: CurrencyBand[number]; state: AcademyDueState; onState: (s: AcademyDueState) => void; onClose: () => void; onReviewed: () => void;
}) {
    const fmt = useFormatDate();
    const { hasPermission, currentUser } = useAuth();
    const awarder = hasPermission('admin:award:certification');
    // Your own certificate is someone else's to renew, an admin's excepted (lib/ownRecord.ts, the server's own rule).
    const ownToo = mayActOnOwnRecord(currentUser?.permissions);
    const headRef = useRef<HTMLHeadingElement>(null);
    const id = row.certificate.id;
    const load = useCallback(async (cursor: string | null) => {
        const r = landRecords(await apiService.getStateSubset(recordsQuery({ cert: id, due: state, dueAfter: cursor })));
        const page = okOrThrow(r?.due, 'who falls due');
        return { rows: page.rows, next: page.next };
    }, [id, state]);
    const pages = useCursorPages<DueRow, string>(load, `${id}/${state}`);
    const after = useCallback(() => { pages.reload(); onReviewed(); }, [pages, onReviewed]);
    const { busy, run } = useRecordAct(after);
    const rows = pages.rows;
    return (
        <Modal open onClose={onClose} size="standard" title={row.certificate.name}
            footer={<ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={onClose}>Done</ActionButton>}>
            <div className="flex flex-col gap-3" data-testid="records-due">
                <div className="flex flex-wrap items-center gap-2">
                    <Segmented label="Which holders" size="sm" options={DUE_OPTIONS} value={state} onChange={(v) => { if (isDueState(v)) onState(v); }} />
                    <span className="flex-1" />
                    {pages.readRows.length > 0 && (
                        <CsvButton name={`academy-due-${row.certificate.name}`} label={`Download the holders of ${row.certificate.name} as CSV`}
                            make={() => dueCsv({ certificationId: id, state, rows: [...pages.readRows], next: null }, row.certificate.name)} />
                    )}
                </div>
                <h3 ref={headRef} tabIndex={-1} className="sr-only">{`${DUE_STATE_WORDS[state]}, page ${pages.page}`}</h3>
                {pages.status === 'error' && rows.length === 0 && <AcademyUnavailable what="the holders" onRetry={pages.retry} data-testid="records-due-unavailable" />}
                {pages.status === 'loading' && rows.length === 0 && <AcademySkeleton rows={3} label="Loading the holders" />}
                {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                    <p className="text-[12.5px] text-mute" data-testid="records-due-none">{state === 'lapsed' ? 'Nobody has lapsed.' : state === 'due' ? 'Nobody is due.' : 'Nobody holds it.'}</p>
                )}
                {rows.length > 0 && (
                    <ul className="flex flex-col divide-y divide-line-2 rounded-[9px] border border-line">
                        {rows.map((h) => (
                            <li key={h.member.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5" data-testid="records-due-row">
                                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                    <PersonChip person={h.member} />
                                    <span className="font-mono text-[11px] tabular-nums text-mute">
                                        <span className={h.lapsed ? 'text-risk' : 'text-warn'}>{`${h.lapsed ? 'Lapsed' : 'Due'} ${fmt.date(h.dueAt)}`}</span>
                                        {` · awarded ${fmt.date(h.awardedAt)}`}
                                        {h.reviewedAt ? ` · reviewed ${fmt.date(h.reviewedAt)}` : ''}
                                    </span>
                                </span>
                                {awarder && (ownToo || h.member.id !== currentUser?.id) && (
                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === `review-${h.member.id}`} data-testid="records-still-holds"
                                        aria-label={`${h.member.name} still holds it`}
                                        onClick={() => void run(`review-${h.member.id}`, 'admin:review_certification', { targetUserId: h.member.id, certificationId: id }, 'Reviewed')}>
                                        Still holds it
                                    </ActionButton>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
                {pages.status === 'error' && rows.length > 0 && <AcademyUnavailable what="the next page" onRetry={pages.retry} />}
                {(rows.length > 0 || pages.page > 1) && (
                    <Pager page={pages.page} pages={null} hasNext={pages.hasOlder} busy={pages.status === 'loading'} noun="holders" nounOne="holder" words="pages"
                        onPage={(p) => (p > pages.page ? pages.older() : pages.newer())} focusRef={headRef} label="Holder pages" />
                )}
            </div>
        </Modal>
    );
}

// ── Band 3: is the Academy working ───────────────────────────────────────────────────────────────────────────────

function WorkingBandCard({ band, reload }: { band: AcademyRecords['working']; reload: () => void }) {
    const w: WorkingBand | null = band.state === 'ok' ? band.data : null;
    const now = useNow(60_000).getTime();
    return (
        <AcademyCard title="Is the Academy working" icon="fa-chart-column" data-testid="records-working"
            aside={w ? <CsvButton name="academy-working" label="Download is the Academy working as CSV" make={() => workingCsv(w)} /> : undefined}>
            {!w
                ? <AcademyUnavailable what="whether the Academy is working" onRetry={reload} data-testid="records-working-unavailable" />
                : (
                    <div className="flex flex-col gap-2 px-4 py-3.5">
                        <p className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint">Last 90 days</p>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="records-figures">
                            <FigureCard label="Certified" count={w.completedLast90}
                                sub={<span className={TONE[certifiedDeltaWords(w).tone]}>{certifiedDeltaWords(w).words}</span>} />
                            <FigureCard label="Finished the lessons, not signed off" count={w.finishedNotSignedOff} tone={w.finishedNotSignedOff > 0 ? 'warn' : 'neutral'}
                                sub={oldestWords(w.finishedOldestAt, now) ?? undefined} />
                            <ShowRateCard w={w} />
                            <FigureCard label="Courses nobody runs" count={w.quietCourses} sub="Published, no run in 90 days" />
                        </div>
                    </div>
                )}
        </AcademyCard>
    );
}

/** The org's show rate over finished runs: present or late of those marked, never a member's. */
function ShowRateCard({ w }: { w: WorkingBand }) {
    const rate = showRate(w);
    return (
        <FigureCard
            label="Show rate on runs"
            figure={rate === null
                ? <span className="block text-[13.5px] font-semibold leading-[34px] text-faint" data-testid="records-show-none">Nobody marked</span>
                : <span className="block text-[34px] font-bold leading-none tracking-[-0.02em] tabular-nums text-ink-2" data-testid="records-show-rate">{`${rate}%`}</span>}
            sub={`${w.showPresentOrLate.toLocaleString('en-GB')} of ${w.showMarked.toLocaleString('en-GB')} marked present or late`}
        />
    );
}

// ── A training record for any member ─────────────────────────────────────────────────────────────────────────────

function OpenARecord() {
    const [open, setOpen] = useState(false);
    return (
        <AcademyCard title="Training records" icon="fa-id-card" data-testid="records-open">
            <div className="px-4 py-3">
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" data-testid="records-find-member"
                    icon={<i className="fa-solid fa-magnifying-glass" aria-hidden="true" />} onClick={() => setOpen(true)}>
                    Find a member
                </ActionButton>
            </div>
            {open && <FindMember onClose={() => setOpen(false)} />}
        </AcademyCard>
    );
}

function FindMember({ onClose }: { onClose: () => void }) {
    const { members = [], orgMeta } = useData();
    const clientRoleId = typeof orgMeta?.clientRoleId === 'number' ? orgMeta.clientRoleId : null;
    const [q, setQ] = useState('');
    const found = teacherCandidates(members, clientRoleId, new Set<number>(), q, PICK_CAP);
    return (
        <Modal open onClose={onClose} size="standard" title="Open a training record"
            footer={<ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={onClose}>Done</ActionButton>}>
            <div className="flex flex-col gap-3" data-testid="records-member-picker">
                <Field label="Find a member">
                    <TextInput value={q} type="search" data-testid="records-member-search" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQ(e.target.value)} />
                </Field>
                {clientRoleId === null
                    ? <p role="status" className="text-[12.5px] text-mute">The member list is unavailable.</p>
                    : found.rows.length === 0
                        ? <MemberPickEmpty testId="records-member-none" />
                        : (
                            <ul className="flex flex-col divide-y divide-line-2 rounded-[9px] border border-line">
                                {found.rows.map((u) => (
                                    <li key={u.id} className="flex items-center gap-3 px-3 py-2" data-testid="records-member-candidate">
                                        <PersonChip person={{ id: u.id, name: u.name, avatarUrl: u.avatarUrl ?? null }} className="min-w-0 flex-1" />
                                        <RecordLink memberId={u.id} name={u.name} />
                                    </li>
                                ))}
                            </ul>
                        )}
                {found.more > 0 && <p className="text-[12px] text-faint">{`${found.more.toLocaleString('en-GB')} more. Search to narrow it.`}</p>}
            </div>
        </Modal>
    );
}
