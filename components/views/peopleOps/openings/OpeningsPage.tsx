import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, Banner, Chip, FilterBar, MonoLabel, Pager, SkeletonRows, usePagedRows, type BarFacet } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import { academyCourseLink } from '../../../../lib/academyLinks';
import type { JobPosting } from '../../../../types';
import { placeClick } from '../../academy/record/useRecordAct';
import { ReadFailed } from '../ReadFailed';
import { wordsOf } from '../peopleOpsClient';
import { openingsFacts, type Fact } from '../shell/peopleOpsShellModel';
import { ApplySheet } from './ApplySheet';
import NominateDialog, { type NominateDialogProps } from './NominateDialog';
import {
    cardStateOf, dateWords, matchesSearch, meetWords, requirementLines, seatsAndCloses,
    type ApplyPolicyView, type CardState, type MyApplicationsView, type Names, type OpeningsRead, type RequirementLine,
} from './openingsModel';

/**
 * Openings at `?view=people-ops&page=openings`, over `people_openings` and the viewer's own requests (`people_my_requests`:
 * their stage in Apply's place, the cooldown date). A card says each requirement by name with its remedy, the vacancy's own
 * lines as "Not checked", and never refuses: Apply opens the form, which reads "Send it anyway" when short. A nomination takes
 * no application; Nominate a member (`hr:nominate`) is drawn for `hr:recruiter`. Manage (Edit, Close) is drawn for `hr:manager`
 * only. The search and the department facet run on the page (the read is one capped page, its meta said in the count); a list
 * longer than a page gets the Pager.
 */

type Act = (action: string, payload: Record<string, unknown>) => Promise<unknown>;
const PAGE = 10;
const FILTER_FROM = 6;

export interface OpeningsPageProps {
    load: () => Promise<OpeningsRead>;
    loadMine: () => Promise<MyApplicationsView>;
    act: Act;
    now: number;
    names: Names;
    can: (permission: string) => boolean;
    /** hr:manager's Edit (the vacancy form). */
    onEdit?: (job: JobPosting) => void;
    onToast: (words: string, tone: 'success' | 'error') => void;
    confirm: (o: { title: string; message: string; confirmText: string; variant?: 'danger' }) => Promise<boolean>;
    /** Bumped when the vacancies change elsewhere (the form saved): the page reads again. */
    refreshKey?: unknown;
    /** No RSI handle on the account: the apply form says to add it first. */
    noHandle?: boolean;
    /** The header's fact, from the rows this read returned (never the v15 bundle's vacancies). */
    onFacts?: (facts: Fact[]) => void;
    /** A certificate gap's Book the course opens the course page (the remedies are sent only to academy:view). */
    onOpenCourse?: (courseId: string) => void;
    /**
     * Structure › Positions, where advertising is set; given only to a viewer who may open it. Without it the advertising
     * prompt is not drawn.
     */
    onSetAdvertising?: () => void;
    /** Whom a recruiter may nominate (the roster less the viewer, Clients and anyone who left). */
    nominees?: NominateDialogProps['members'];
}

const NO_NOMINEES: NominateDialogProps['members'] = [];

export default function OpeningsPage({ load, loadMine, act, now, names, can, onEdit, onToast, confirm, refreshKey, noHandle = false, onFacts, onOpenCourse, onSetAdvertising, nominees = NO_NOMINEES }: OpeningsPageProps) {
    const [read, setRead] = useState<{ status: 'loading' | 'ready' | 'error'; data: OpeningsRead | null }>({ status: 'loading', data: null });
    const factsRef = useRef(onFacts);
    useEffect(() => { factsRef.current = onFacts; });
    useEffect(() => {
        const d = read.data;
        factsRef.current?.(d?.audience === 'member' ? openingsFacts(d.rows.length, d.meta !== null && !d.meta.saturated) : []);
    }, [read.data]);
    const [mine, setMine] = useState<MyApplicationsView | null>(null);
    const [tick, setTick] = useState(0);
    const reread = useCallback(() => setTick((t) => t + 1), []);
    useEffect(() => {
        let live = true;
        load().then((data) => { if (live) setRead({ status: 'ready', data }); }, () => { if (live) setRead((r) => ({ status: 'error', data: r.data })); });
        // The viewer's own requests steer the verb only: unread, the card offers Apply and the server answers in words.
        loadMine().then((m) => { if (live) setMine(m); }, () => { if (live) setMine(null); });
        return () => { live = false; };
    }, [load, loadMine, tick, refreshKey]);

    const [query, setQuery] = useState('');
    const [department, setDepartment] = useState<string | null>(null);
    const rows = useMemo(() => (read.data?.audience === 'member' ? read.data.rows : []), [read.data]);
    const departments = useMemo(() => [...new Set(rows.map((r) => r.department).filter((d) => d !== ''))].sort(), [rows]);
    const shown = useMemo(() => rows.filter((r) => matchesSearch(r, query) && (department === null || r.department === department)), [rows, query, department]);
    const paged = usePagedRows(shown, PAGE, `${query}|${department ?? ''}`);
    const policy: ApplyPolicyView | null = read.data?.policy ?? null;
    const remedies = read.data?.audience === 'member' ? read.data.remedies ?? null : null;

    // The advertising prompt, kept ("Keep as it is"): gone at once; the server's set-up answer keeps it gone for good.
    const [keptAdvertising, setKeptAdvertising] = useState(false);
    const [keeping, setKeeping] = useState(false);
    const advertise = read.data?.audience === 'member' && !keptAdvertising ? read.data.advertise ?? null : null;
    const keepAdvertising = async () => {
        setKeeping(true);
        try {
            await act('admin:keep_advertising', {});
            setKeptAdvertising(true);
        } catch (err) {
            onToast(wordsOf(err, "That wasn't saved. Try again."), 'error');
        } finally {
            setKeeping(false);
        }
    };

    const [applying, setApplying] = useState<{ opening: JobPosting; lines: RequirementLine[]; checked: { met: number; of: number } | null } | null>(null);
    const manager = can('hr:manager');
    // An org taking general applications only refuses any act on an opening: neither Apply nor a nomination is offered.
    const nominates = can('hr:recruiter') && policy?.named !== false;
    const [nominating, setNominating] = useState<{ id: string; title: string } | null>(null);

    const withdraw = async (caseId: string) => {
        const ok = await confirm({ title: 'Withdraw your application?', message: 'It closes now. You can apply again while the opening stays open.', confirmText: 'Withdraw', variant: 'danger' });
        if (!ok) return;
        try {
            await act('hr:withdraw_request', { caseId });
            onToast('Application withdrawn.', 'success');
            reread();
        } catch (err) {
            onToast(wordsOf(err, "That wasn't withdrawn. Try again."), 'error');
        }
    };
    const closeOpening = async (o: JobPosting) => {
        const ok = await confirm({ title: `Close ${o.title}?`, message: 'It stops taking applications and leaves Openings. Applications already made stay.', confirmText: 'Close it' });
        if (!ok) return;
        try {
            await act('hr:update_job_status', { id: o.id, status: 'Closed' });
            onToast('Opening closed.', 'success');
            reread();
        } catch (err) {
            onToast(wordsOf(err, "That opening wasn't closed. Try again."), 'error');
        }
    };

    if (read.status === 'loading' && !read.data) {
        return <SkeletonRows rows={4} bar="h-20 rounded-xl" label="Reading the openings" delay={SKELETON_DELAY_MS} className="py-10" data-testid="openings-loading" />;
    }
    if (!read.data) return <ReadFailed what="the openings" onRetry={reread} />;

    const facets: BarFacet[] = departments.length > 1 ? [{
        key: 'department', name: 'Department', icon: 'fa-sitemap', value: department,
        options: departments.map((d) => ({ value: d, label: d })),
        onChange: (v: string | number | null) => setDepartment(typeof v === 'string' ? v : null),
    }] : [];
    const meta = read.data.meta;

    return (
        <div className="flex flex-col gap-4" data-testid="openings-page">
            {read.status === 'error' && <ReadFailed what="the openings" words="Couldn't refresh. This is what was read last." onRetry={reread} />}
            {advertise && onSetAdvertising && (
                <Banner
                    tone="info"
                    data-testid="openings-advertise-prompt"
                    title={advertise.unadvertised === 1 ? "A position isn't advertised" : `${advertise.unadvertised.toLocaleString('en-GB')} positions aren't advertised`}
                    action={(
                        <span className="flex flex-wrap items-center gap-3">
                            <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onSetAdvertising} data-testid="openings-advertise-set">Set advertising</ActionButton>
                            <ActionButton variant="link" size="sm" className="max-md:min-h-11" loading={keeping} onClick={() => { void keepAdvertising(); }} data-testid="openings-advertise-keep">Keep as it is</ActionButton>
                        </span>
                    )}
                >
                    {advertise.unadvertised === 1
                        ? "Members can't see its vacancies or apply for them until you choose where it is advertised."
                        : "Members can't see their vacancies or apply for them until you choose where each is advertised."}
                </Banner>
            )}
            {rows.length > FILTER_FROM && (
                <FilterBar
                    label="Filter openings"
                    search={{ value: query, onChange: setQuery, placeholder: 'Title or department', maxLength: 80 }}
                    facets={facets}
                    count={{ shown: shown.length, total: meta?.saturated ? null : rows.length, noun: 'openings', nounOne: 'opening', order: 'newest first' }}
                />
            )}
            {rows.length === 0 ? (
                <p className="py-10 text-[13px] text-mute" data-testid="openings-none">No openings right now.</p>
            ) : shown.length === 0 ? (
                <p className="py-6 text-[13px] text-mute" data-testid="openings-none-shown">No opening matches that.</p>
            ) : (
                <ul className="flex flex-col gap-3 list-none sf-stagger" data-testid="openings-list">
                    {paged.rows.map((o) => {
                        const { lines, checked, unreadable } = requirementLines(o, names, now, remedies);
                        const state = cardStateOf(o, mine, now, policy);
                        return (
                            <OpeningCard
                                key={o.id}
                                opening={o}
                                lines={lines}
                                checked={checked}
                                unreadable={unreadable}
                                state={state}
                                onApply={() => setApplying({ opening: o, lines, checked })}
                                onWithdraw={state.kind === 'applied' ? () => { void withdraw(state.caseId); } : undefined}
                                onNominate={nominates ? () => setNominating({ id: o.id, title: o.title }) : undefined}
                                onEdit={manager && onEdit ? () => onEdit(o) : undefined}
                                onClose={manager ? () => { void closeOpening(o); } : undefined}
                                onOpenCourse={onOpenCourse}
                            />
                        );
                    })}
                </ul>
            )}
            {shown.length > PAGE && (
                <Pager page={paged.page} pages={paged.pages} total={shown.length} noun="openings" nounOne="opening" order="newest first" onPage={paged.setPage} />
            )}
            {meta?.saturated && <p className="text-xs text-mute" data-testid="openings-saturated">Showing the newest {rows.length}. Older openings are not listed here.</p>}
            <ApplySheet
                open={applying !== null}
                opening={applying ? { id: applying.opening.id, title: applying.opening.title } : null}
                shortfall={applying?.checked ? { ...applying.checked, short: applying.lines.filter((l) => l.state === 'short').map((l) => l.label) } : null}
                policy={policy}
                noHandle={noHandle}
                act={act}
                onClose={() => setApplying(null)}
                onDone={() => { setApplying(null); onToast('Application sent.', 'success'); reread(); }}
            />
            {nominating && (
                <NominateDialog
                    opening={nominating}
                    members={nominees}
                    act={act}
                    onClose={() => setNominating(null)}
                    onDone={() => { setNominating(null); onToast('Nomination sent to Recruitment.', 'success'); reread(); }}
                />
            )}
        </div>
    );
}

const KIND_WORDS: Readonly<Record<RequirementLine['kind'], string>> = Object.freeze({
    unit: 'Unit', rank: 'Rank', certification: 'Cert', specialisation: 'Speciality', tenure_days: 'Service', free: 'Not checked',
});

interface OpeningCardProps {
    opening: JobPosting;
    lines: RequirementLine[];
    checked: { met: number; of: number } | null;
    unreadable: boolean;
    state: CardState;
    onApply: () => void;
    onWithdraw?: () => void;
    onNominate?: () => void;
    onEdit?: () => void;
    onClose?: () => void;
    onOpenCourse?: (courseId: string) => void;
}

export function OpeningCard({ opening: o, lines, checked, unreadable, state, onApply, onWithdraw, onNominate, onEdit, onClose, onOpenCourse }: OpeningCardProps) {
    const short = lines.filter((l) => l.state === 'short');
    const facts = seatsAndCloses(o);
    const nomination = state.kind === 'nomination';
    const head = (
        <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
                {o.department && <Chip tone="accent" size="sm" boxed>{o.department}</Chip>}
                {nomination && <MonoLabel size="xs" tone="mute">By nomination</MonoLabel>}
                {facts.length > 0 && <MonoLabel size="xs" tone="mute" data-testid="opening-facts">{facts.join(' · ')}</MonoLabel>}
            </div>
            <h3 className="mt-2.5 text-[17px] font-semibold leading-tight text-ink">{o.title}</h3>
            {o.description && <p className="mt-2 text-[13px] leading-[1.6] text-mute text-pretty max-w-[62ch]">{o.description}</p>}
            {(o.commitment || o.readerLabel) && (
                <p className="mt-2 text-xs text-mute">
                    {[o.commitment, o.readerLabel ? `Read by ${o.readerLabel}` : null].filter(Boolean).join(' · ')}
                </p>
            )}
        </div>
    );
    const manage = (
        <>
            {onNominate && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onNominate} data-testid="opening-nominate">Nominate a member</ActionButton>}
            {onEdit && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onEdit} data-testid="opening-edit">Edit</ActionButton>}
            {onClose && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onClose} data-testid="opening-close">Close</ActionButton>}
        </>
    );

    // 1d: an opening whose every checked part is met, with no line of its own, is one line: the head, the count, Apply.
    if (state.kind === 'open' && checked && checked.met === checked.of && !unreadable && lines.every((l) => l.state === 'met')) {
        return (
            <li className="rounded-xl border border-line-2 bg-panel" data-testid="opening-card" data-opening={o.id} data-opening-form="met">
                <div className="flex flex-col gap-3 px-4 py-4 md:flex-row md:items-center md:px-5">
                    {head}
                    <div className="flex flex-wrap items-center gap-2.5 md:justify-end">
                        <p className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-ok" data-testid="opening-meet">
                            <i className="fa-solid fa-circle-check text-[11px]" aria-hidden="true" />
                            {meetWords(checked)}
                        </p>
                        {manage}
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={onApply} data-testid="opening-apply">Apply</ActionButton>
                    </div>
                </div>
            </li>
        );
    }

    return (
        <li className={cx('rounded-xl border bg-panel overflow-hidden', short.length > 0 ? 'border-line' : 'border-line-2')} data-testid="opening-card" data-opening={o.id}>
            <div className="flex flex-col lg:flex-row gap-4 px-4 py-4 md:px-5">
                {head}
                {(lines.length > 0 || unreadable) && (
                    <div className="lg:w-[340px] shrink-0 rounded-lg border border-line-2 bg-well px-3.5 py-3" data-testid="opening-requirements">
                        {checked && <MonoLabel size="xs" tone={checked.met === checked.of ? 'ok' : 'warn'} as="p" data-testid="opening-meet">{meetWords(checked)}</MonoLabel>}
                        {unreadable && <p className="text-xs text-mute" data-testid="opening-bar-unreadable">{"Couldn't read this opening's requirements."}</p>}
                        <ul className={cx('flex flex-col gap-1.5 list-none', (checked || unreadable) && 'mt-2.5')}>
                            {lines.map((l) => (
                                <li key={l.key} className="text-[12.5px] leading-[1.45]" data-requirement={l.state}>
                                    <span className="flex items-start gap-2">
                                        <i
                                            className={cx('fa-solid text-[11px] mt-[3px] w-3 text-center', l.state === 'met' ? 'fa-circle-check text-ok' : l.state === 'short' ? 'fa-circle-xmark text-warn' : 'fa-circle-minus text-faint')}
                                            aria-hidden="true"
                                        />
                                        <span className={cx('flex-1 min-w-0', l.state === 'short' ? 'text-warn' : 'text-ink-2')}>
                                            {l.label}
                                            <span className="sr-only">{l.state === 'met' ? ', met' : l.state === 'short' ? ', not met' : ''}</span>
                                        </span>
                                        <MonoLabel size="xs" tone="faint" className="shrink-0">{l.state === 'unchecked' && l.kind !== 'free' ? 'Not checked' : KIND_WORDS[l.kind]}</MonoLabel>
                                    </span>
                                    {l.remedy && (
                                        <span className="block pl-5 text-xs text-mute" data-testid="opening-remedy">
                                            {l.remedy}
                                            {l.course && (() => {
                                                const course = l.course;
                                                return (
                                                    <>
                                                        {' · '}
                                                        <a
                                                            href={academyCourseLink(course.courseId)}
                                                            onClick={onOpenCourse ? placeClick(() => onOpenCourse(course.courseId)) : undefined}
                                                            className="font-semibold text-accent hover:text-accent-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line"
                                                            aria-label={`Book the course: ${course.courseTitle}`}
                                                            data-testid="opening-book-course"
                                                        >
                                                            Book the course
                                                        </a>
                                                    </>
                                                );
                                            })()}
                                        </span>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </div>
            <div className="flex flex-wrap items-center gap-2.5 border-t border-line-2 px-4 py-3 md:px-5">
                <p className="flex-1 min-w-[200px] text-xs leading-[1.5] text-mute text-pretty" data-testid="opening-footnote">
                    {nomination ? 'Nominated by command. Not open to application.'
                        : state.kind === 'applied' ? `Your application: ${state.stage}.`
                            : state.kind === 'cooldown' ? `You may apply again from ${dateWords(state.until)}.`
                                : state.kind === 'general' ? 'This org takes general applications only, not to an opening.'
                                    : short.length > 0 ? `You can apply without ${short.map((l) => l.label).join(', ')}. It is flagged on your case, not hidden.`
                                        : checked ? 'You meet what this opening asks.' : ''}
                </p>
                {manage}
                {state.kind === 'applied' && onWithdraw && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onWithdraw} data-testid="opening-withdraw">Withdraw</ActionButton>}
                {state.kind === 'open' && <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={onApply} data-testid="opening-apply">Apply</ActionButton>}
            </div>
        </li>
    );
}
