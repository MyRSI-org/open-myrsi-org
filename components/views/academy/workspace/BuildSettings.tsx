import React, { useId, useMemo, useRef, useState } from 'react';
import { academyErrWords } from '../academyRefusal';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { ActionButton, ChoiceCard, Field, Select, TextInput } from '../../../shared/ui';
import InlineAsk from '../../../shared/ui/surface/InlineAsk';
import { cx } from '../../../shared/ui/surface/cx';
import { ACADEMY_DELIVERIES, type AcademyDelivery } from '../../../../lib/academy';
import { POSITION_REQUIREMENTS_MAX, type PositionRequirement } from '../../../../lib/structure/requirements';
import { serviceWords } from '../../peopleOps/openings/openingsModel';
import { DELIVERY_CHOICE_WORDS } from '../courses/coursesModel';
import { AcademyCard, AcademyUnavailable, PersonChip } from '../learning/learningParts';
import type { AcademyPerson } from '../../../../lib/academyReads';
import type { PendingActResult } from '../../../shared/ui/surface/usePendingAct';
import { MemberTickList } from './MemberPicks';
import { useMemberTicks } from './useMemberTicks';
import { useUnsavedWork } from './unsavedWork';
import { useWorkspaceAct } from './useWorkspaceAct';
import {
    ACCESS_CHOICE_WORDS, ARCHIVE_RUNS_OPEN_WORDS, DELIVERY_LOCKED_WORDS, TENURE_PROBLEM, accessChoice, accessStaysWords, archiveOffer,
    deliveryChangeProblem, mayDelete, requirementKey, setupOpenable, teachableSet, tenureValue, withRequirement, type DeliveryLock, type SetupKey,
} from './buildModel';
import { splitRuns, type CourseStaff, type WorkspaceRecord } from './workspaceModel';

/**
 * One card, five lines (how it runs, who can get on it, what it asks for, what it awards, who teaches it), each saying
 * where the course stands in a sentence. A line the viewer may change is a button that opens it in place (the choice cards,
 * the requirement chips, the award select, the teacher picker); a choice saves as it is chosen and the line closes. A line
 * is openable only while Build is editable (the phase gate: none in review) and only for whoever the server lets do it
 * (hidden, never greyed): how it runs and who can get on it are a Learning Manager's (academy:manage); the award also needs
 * admin:award:certification; requirements and teachers are the course's staff's. How it runs changes until the first person
 * enrols, then the lock says why; a change is asked in place under the choice cards, saying who can get on it stays (the
 * change never writes access) or the server's words for a change it always refuses. Then the closing line: Archive (a
 * manager's; "Finish or cancel its runs first." while a run is scheduled or under way) or Restore, and Delete on a draft or
 * an archived course, each asked in place with its consequence.
 */

const CERT_NONE = '';

interface Named { id: number; name: string }
function useLists() {
    const { units = [], ranks = [], certifications = [], specializationTags = [] } = useData();
    return useMemo(() => ({
        units: (units as Named[]).map((u) => ({ id: u.id, name: u.name })),
        ranks: (ranks as Named[]).map((r) => ({ id: r.id, name: r.name })),
        certifications: (certifications as Named[]).map((c) => ({ id: c.id, name: c.name })),
        specialisations: (specializationTags as Named[]).map((s) => ({ id: s.id, name: s.name })),
    }), [units, ranks, certifications, specializationTags]);
}
type Lists = ReturnType<typeof useLists>;

function requirementLabel(r: PositionRequirement, lists: Lists): string {
    if (r.kind === 'certification') return `Holds ${lists.certifications.find((c) => c.id === r.certificationId)?.name ?? 'a certificate'}`;
    if (r.kind === 'specialisation') return `Has ${lists.specialisations.find((s) => s.id === r.specialisationId)?.name ?? 'a specialisation'}`;
    return serviceWords(r.days);
}

const n = (v: number) => v.toLocaleString('en-GB');

// ── The setup card ────────────────────────────────────────────────────────────────────────────────────────────────

export function SetupCard({ record, staff, editable, canManage, canSetAward, lock, open, onOpen, reload }: {
    record: WorkspaceRecord; staff: CourseStaff; editable: boolean; canManage: boolean; canSetAward: boolean; lock: DeliveryLock;
    /** The line open in place (one at a time), and the way to open or close one; Build owns it so a failing check can open its line. */
    open: SetupKey | null; onOpen: (key: SetupKey | null) => void; reload: () => void;
}) {
    const lists = useLists();
    const may = (k: SetupKey) => setupOpenable(k, { editable, canManage, canSetAward, lock });
    const line = (k: SetupKey) => ({ k, openable: may(k), open: open === k && may(k), onToggle: () => onOpen(open === k ? null : k), onClose: () => onOpen(null) });
    const s = staff.build.settings;
    // Each line's change paints its value at once and holds it until the course is read again; a second change on a line
    // waits for the one out; a refusal takes the paint back and is said under the line, in the server's words. No toast.
    const delivery = useWorkspaceAct<AcademyDelivery>(record, reload);
    const access = useWorkspaceAct<'open' | 'gated'>(record, reload);
    const asking = useWorkspaceAct<AskSet>(record, reload);
    const awarding = useWorkspaceAct<number | null>(record, reload);
    const teaching = useWorkspaceAct<AcademyPerson[]>(record, reload);
    const read = record.requirements;
    const set = asking.shown('requirements', { unitId: s.unitId, minRankId: s.minRankId, items: read.items });
    // The read's own name for what it holds; a painted pick's from the list it was picked from.
    const named = (id: number | null, held: number | null, list: readonly Named[], heldName: { name: string } | null) =>
        (id === null ? null : id === held ? heldName?.name ?? null : list.find((x) => x.id === id)?.name ?? null);
    const unitName = named(set.unitId, s.unitId, lists.units, read.unit);
    const rankName = named(set.minRankId, s.minRankId, lists.ranks, read.minRank);
    const asks = [
        ...(unitName ? [`In ${unitName}`] : []),
        ...(rankName ? [`${rankName} or above`] : []),
        ...set.items.map((r) => requirementLabel(r, lists)),
    ];
    const award = record.award;
    const awardId = awarding.shown('award', s.certificationId);
    const teachers = teaching.shown('teachers', s.instructors);
    const runs = delivery.shown('delivery', record.delivery);
    return (
        <AcademyCard title="Setup" icon="fa-sliders" data-testid="setup-card">
            <ul className="divide-y divide-line-2">
                <SetupLine {...line('delivery')} label="How it runs" value={DELIVERY_CHOICE_WORDS[runs].title}
                    refusal={open === 'delivery' ? undefined : delivery.refusals.get('delivery')}
                    extra={canManage && lock === 'locked'
                        ? (
                            <p className="flex items-start gap-2 px-4 pb-3 text-[12.5px] text-mute" data-testid="delivery-lock">
                                <i className="fa-solid fa-lock mt-0.5 text-[11px] text-faint" aria-hidden="true" />
                                {DELIVERY_LOCKED_WORDS}
                            </p>
                        )
                        : null}>
                    <DeliveryPanel record={record} staff={staff} busy={delivery.busy('delivery')} refusal={delivery.refusals.get('delivery')} onDone={() => onOpen(null)}
                        change={(d) => delivery.run('delivery', d, 'academy:set_course_delivery', { courseId: record.id, delivery: d })} />
                </SetupLine>
                <SetupLine {...line('access')} label="Who can get on it" value={ACCESS_CHOICE_WORDS[access.shown('access', accessChoice(record.access))].title}
                    refusal={access.refusals.get('access')}>
                    <AccessPanel current={access.shown('access', accessChoice(record.access))}
                        choose={(a) => { void access.run('access', a, 'academy:set_course_access', { courseId: record.id, access: a }); onOpen(null); }} />
                </SetupLine>
                <SetupLine {...line('requirements')} label="What it asks for" value={asks.length === 0 ? 'Nothing' : asks.join(' · ')}
                    refusal={asking.refusals.get('requirements')}>
                    <RequirementsPanel record={record} staff={staff} lists={lists} shown={set}
                        send={(next) => { void asking.run('requirements', next, 'academy:set_course_requirements', { courseId: record.id, unitId: next.unitId, minRankId: next.minRankId, requirements: next.items }); }} />
                </SetupLine>
                <SetupLine {...line('award')} label="What it awards"
                    value={awardId !== s.certificationId
                        ? awardId === null ? 'No certificate' : (lists.certifications.find((c) => c.id === awardId)?.name ?? 'A certificate')
                        : award.state === 'unavailable'
                            ? 'Unavailable'
                            : award.data
                                ? `${award.data.certificate.name} · ${n(award.data.holders)} ${award.data.holders === 1 ? 'member holds' : 'members hold'} it${award.data.positions.length > 0 ? ` · asked for by ${award.data.positions.map((p) => p.name).join(', ')}` : ''}`
                                : 'No certificate'}
                    refusal={awarding.refusals.get('award')}
                    extra={award.state === 'unavailable' && awardId === s.certificationId ? <AcademyUnavailable what="what it awards" onRetry={reload} className="pt-0" data-testid="award-unavailable" /> : null}>
                    <AwardPanel record={record} current={awardId}
                        choose={(id) => { void awarding.run('award', id, 'academy:set_course_certification', { courseId: record.id, certificationId: id }); onOpen(null); }} />
                </SetupLine>
                <SetupLine {...line('teachers')} label="Who teaches it" value={teachers.length === 0 ? 'Nobody yet' : `${n(teachers.length)} ${teachers.length === 1 ? 'teacher' : 'teachers'}`}
                    refusal={teaching.refusals.get('teachers')}>
                    <TeachersPanel teachers={teachers} canTeach={teachableSet(staff.teachable)}
                        add={(picked) => teaching.run('teachers', [...teachers, ...picked], 'academy:add_course_instructors', { courseId: record.id, targetUserIds: picked.map((p) => p.id) })}
                        remove={(p, alsoRuns) => { void teaching.run('teachers', teachers.filter((t) => t.id !== p.id), 'academy:remove_course_instructor', { courseId: record.id, targetUserId: p.id, ...(alsoRuns ? { alsoRuns: true } : {}) }); }} />
                </SetupLine>
            </ul>
        </AcademyCard>
    );
}

/**
 * One line: its name, its value in words, and (when the viewer may change it) the whole line a button that opens it in
 * place. Esc in the open line closes it. `extra` sits under the line whether or not it is open (a lock, an unavailable read);
 * `refusal`, the server's words for the line's last change that did not go through, too.
 */
function SetupLine({ k, label, value, openable, open, onToggle, onClose, extra, refusal, children }: {
    k: SetupKey; label: string; value: string; openable: boolean; open: boolean; onToggle: () => void; onClose: () => void;
    extra?: React.ReactNode; refusal?: string; children: React.ReactNode;
}) {
    const panelId = useId();
    const buttonRef = useRef<HTMLButtonElement>(null);
    const row = (
        <>
            <span className="w-28 shrink-0 pt-px font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint sm:w-40">{label}</span>
            <span className="min-w-0 flex-1 text-[13px] text-ink-2 wrap-break-word" data-testid={`${k}-value`}>{value}</span>
        </>
    );
    return (
        <li data-testid="setup-line" data-line={k} data-open={open ? 'true' : 'false'}>
            {openable
                ? (
                    <button ref={buttonRef} type="button" aria-expanded={open} aria-controls={panelId} data-testid={`setup-open-${k}`} onClick={onToggle}
                        className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-accent-line max-md:min-h-11">
                        {row}
                        <i aria-hidden="true" className={cx('fa-solid mt-0.5 shrink-0 text-[10px] text-faint', open ? 'fa-chevron-up' : 'fa-chevron-down')} />
                    </button>
                )
                : <div className="flex items-start gap-3 px-4 py-3">{row}</div>}
            {extra}
            {refusal && (
                <p role="alert" className="flex items-start gap-1.5 px-4 pb-3 text-[12.5px] text-risk" data-testid={`${k}-refusal`}>
                    <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                    <span className="min-w-0 wrap-break-word">{refusal}</span>
                </p>
            )}
            {openable && open && (
                <div id={panelId} className="animate-rise border-t border-line-2 px-4 py-3.5" data-testid={`setup-panel-${k}`}
                    onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onClose(); buttonRef.current?.focus(); } }}>
                    {children}
                </div>
            )}
        </li>
    );
}

// ── How it runs ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The three choices; a different one is asked in place: what stays, or the server's words for a change it always refuses. */
function DeliveryPanel({ record, staff, busy, refusal, change, onDone }: {
    record: WorkspaceRecord; staff: CourseStaff; busy: boolean; refusal: string | undefined;
    change: (d: AcademyDelivery) => Promise<PendingActResult>; onDone: () => void;
}) {
    const [asked, setAsked] = useState<AcademyDelivery | null>(null);
    const problem = asked ? deliveryChangeProblem(asked, record, staff.runs.rows) : null;
    return (
        <div className="flex flex-col gap-3">
            <div data-testid="delivery-cards">
                <ChoiceCard
                    name="course-delivery"
                    legend="How it runs"
                    hideLegend
                    options={ACADEMY_DELIVERIES.map((d) => ({ value: d, title: DELIVERY_CHOICE_WORDS[d].title, sentence: DELIVERY_CHOICE_WORDS[d].sentence, icon: DELIVERY_CHOICE_WORDS[d].icon }))}
                    value={asked ?? record.delivery}
                    onChange={(d) => setAsked(d === record.delivery ? null : d)}
                    columns={3}
                />
            </div>
            {asked && problem && (
                <div role="group" aria-label="Change how it runs" className="flex flex-col gap-2 rounded-lg border border-warn/40 bg-well px-3 py-2.5" data-testid="delivery-ask"
                    onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAsked(null); } }}>
                    <p className="text-[12.5px] text-mute" data-testid="delivery-access-stays">{accessStaysWords(record.access)}</p>
                    <p role="alert" className="text-[12.5px] text-risk" data-testid="delivery-problem">{problem}</p>
                    <ActionButton variant="ghost" size="sm" className="self-start max-md:min-h-11" onClick={() => setAsked(null)}>Keep it as it is</ActionButton>
                </div>
            )}
            {asked && !problem && (
                <div data-testid="delivery-ask">
                    <InlineAsk
                        question="Change how it runs?"
                        consequence={<span data-testid="delivery-access-stays">{accessStaysWords(record.access)}</span>}
                        confirmLabel="Change it"
                        keepLabel="Keep it as it is"
                        tone="warn"
                        busy={busy}
                        refusal={refusal}
                        onKeep={() => setAsked(null)}
                        onConfirm={() => { void change(asked).then((r) => { if (r.ok) { setAsked(null); onDone(); } }); }}
                    />
                </div>
            )}
        </div>
    );
}

// ── Who can get on it ─────────────────────────────────────────────────────────────────────────────────────────────

/** The two answers; a tap saves it and closes the line (the line paints it at once). */
function AccessPanel({ current, choose }: { current: 'open' | 'gated'; choose: (a: 'open' | 'gated') => void }) {
    return (
        <div data-testid="access-cards">
            <ChoiceCard
                name="course-access"
                legend="Who can get on it"
                hideLegend
                options={(['open', 'gated'] as const).map((a) => ({ value: a, title: ACCESS_CHOICE_WORDS[a].title, sentence: ACCESS_CHOICE_WORDS[a].sentence }))}
                value={current}
                onChange={(a) => { if (a !== current) choose(a); }}
                columns={2}
            />
        </div>
    );
}

// ── What it asks for ──────────────────────────────────────────────────────────────────────────────────────────────

interface AskSet { unitId: number | null; minRankId: number | null; items: PositionRequirement[] }
type AddKind = 'certification' | 'specialisation' | 'tenure_days';

/**
 * The unit, the lowest rank and the chips, each change a write of the whole set (`set_course_requirements` takes the set),
 * built on what shows: painted at once and held until the course is read again; a change made while one is out waits for it
 * (the line's queue); a refusal takes the paint back, its words under the line.
 */
function RequirementsPanel({ record, staff, lists, shown, send }: { record: WorkspaceRecord; staff: CourseStaff; lists: Lists; shown: AskSet; send: (next: AskSet) => void }) {
    const s = staff.build.settings;
    const read = record.requirements;
    const [kind, setKind] = useState<AddKind>('certification');
    const [days, setDays] = useState('');
    const [tried, setTried] = useState(false);
    // A binding the loaded lists do not carry stays a choice under the record's own name, so the select never draws blank.
    const units = s.unitId !== null && !lists.units.some((u) => u.id === s.unitId) ? [...lists.units, { id: s.unitId, name: read.unit?.name ?? 'Current unit' }] : lists.units;
    const ranks = s.minRankId !== null && !lists.ranks.some((r) => r.id === s.minRankId) ? [...lists.ranks, { id: s.minRankId, name: read.minRank?.name ?? 'Current rank' }] : lists.ranks;
    const choices = kind === 'certification'
        ? lists.certifications.filter((c) => !shown.items.some((r) => r.kind === 'certification' && r.certificationId === c.id))
        : lists.specialisations.filter((x) => !shown.items.some((r) => r.kind === 'specialisation' && r.specialisationId === x.id));
    const full = shown.items.length >= POSITION_REQUIREMENTS_MAX;
    const num = (v: string): number | null => (v === '' ? null : Number(v));
    const addTenure = () => {
        setTried(true);
        const tenure = tenureValue(days);
        if (tenure === 'bad') return;
        send({ ...shown, items: withRequirement(shown.items, { kind: 'tenure_days', days: tenure }) });
        setDays('');
        setTried(false);
    };
    return (
        <div className="flex flex-col gap-3.5" data-testid="requirements-form">
            <div className="grid gap-3 md:grid-cols-2">
                <Field label="Unit">
                    <Select value={shown.unitId ?? ''} data-testid="req-unit" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => send({ ...shown, unitId: num(e.target.value) })}>
                        <option value="">Any unit</option>
                        {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </Select>
                </Field>
                <Field label="Lowest rank">
                    <Select value={shown.minRankId ?? ''} data-testid="req-rank" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => send({ ...shown, minRankId: num(e.target.value) })}>
                        <option value="">Any rank</option>
                        {ranks.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </Select>
                </Field>
            </div>
            {shown.items.length > 0 && (
                <ul className="flex flex-wrap gap-2" aria-label="It asks for">
                    {shown.items.map((r) => (
                        <li key={requirementKey(r)} className="flex items-center gap-1 rounded-full border border-line bg-well py-1 pl-3 pr-1 text-[12.5px] text-ink" data-testid="requirement">
                            {requirementLabel(r, lists)}
                            <button type="button" aria-label={`Remove ${requirementLabel(r, lists)}`} className="grid size-6 place-items-center rounded-full text-faint hover:text-ink max-md:size-9"
                                onClick={() => send({ ...shown, items: shown.items.filter((x) => requirementKey(x) !== requirementKey(r)) })}>
                                <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {!full && (
                <div className="grid items-end gap-3 md:grid-cols-[10rem_minmax(0,1fr)_auto]">
                    <Field label="Add">
                        <Select value={kind} data-testid="req-kind" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { setKind(e.target.value as AddKind); setTried(false); }}>
                            <option value="certification">A certificate</option>
                            <option value="specialisation">A specialisation</option>
                            <option value="tenure_days">Service time</option>
                        </Select>
                    </Field>
                    {kind === 'tenure_days'
                        ? (
                            <>
                                <Field label="Days served" error={tried && tenureValue(days) === 'bad' ? TENURE_PROBLEM : null}>
                                    <TextInput value={days} inputMode="numeric" data-testid="req-days"
                                        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setDays(e.target.value)}
                                        onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); addTenure(); } }} />
                                </Field>
                                <ActionButton variant="ghost" size="md" className="max-md:min-h-11" data-testid="req-add" onClick={addTenure}>Add</ActionButton>
                            </>
                        )
                        : (
                            <Field label={kind === 'certification' ? 'Certificate' : 'Specialisation'} className="md:col-span-2">
                                {/* A pick is the add: it saves as it is chosen. */}
                                <Select value="" data-testid="req-pick"
                                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                                        const id = Number(e.target.value);
                                        if (!id) return;
                                        send({ ...shown, items: withRequirement(shown.items, kind === 'certification' ? { kind: 'certification', certificationId: id } : { kind: 'specialisation', specialisationId: id }) });
                                    }}>
                                    <option value="">Choose one</option>
                                    {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                                </Select>
                            </Field>
                        )}
                </div>
            )}
        </div>
    );
}

// ── What it awards ────────────────────────────────────────────────────────────────────────────────────────────────

/** The certificate select; a pick saves it and closes the line (the line paints it at once). */
function AwardPanel({ record, current, choose }: { record: WorkspaceRecord; current: number | null; choose: (id: number | null) => void }) {
    const { certifications = [] } = useData();
    const award = record.award;
    const options = (certifications as Named[]).map((c) => ({ id: c.id, name: c.name }));
    if (current !== null && !options.some((c) => c.id === current)) options.push({ id: current, name: award.state === 'ok' && award.data ? award.data.certificate.name : 'Current certificate' });
    return (
        <Field label="Awards">
            <Select value={current ?? CERT_NONE} data-testid="award-select"
                onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                    const id = e.target.value === CERT_NONE ? null : Number(e.target.value);
                    if (id !== current) choose(id);
                }}>
                <option value={CERT_NONE}>No certificate</option>
                {options.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
        </Field>
    );
}

// ── Who teaches it ────────────────────────────────────────────────────────────────────────────────────────────────

/** Add N sends at most this many in one go: the server's own batch cap (lib/db/academy.ts addCourseInstructors). */
const TEACHERS_MAX = 100;

/**
 * Who teaches it, each with Remove, and the members off the Client role (by its id) to tick, found by name, the ticks kept
 * across searches: in place. Add N sends them in ONE academy:add_course_instructors. A pick or a Remove shows at once, the
 * ticks it sent dropped and the focus on the search; a second waits for the one out; a refusal puts the list back, its words
 * under the line, and the ticks it sent back too, beside any made while it was out. Only members who hold academy:instruct
 * are offered (`canTeach`). Remove asks in place first, with whether to take them off this course's runs too (`alsoRuns`, the
 * course's runs they teach as their own instructor).
 */
function TeachersPanel({ teachers, canTeach, add, remove }: {
    teachers: AcademyPerson[]; canTeach: ReadonlySet<number> | null; add: (picked: AcademyPerson[]) => Promise<PendingActResult>;
    remove: (p: AcademyPerson, alsoRuns: boolean) => void;
}) {
    const ticks = useMemberTicks(TEACHERS_MAX);
    const [asking, setAsking] = useState<number | null>(null);
    const [alsoRuns, setAlsoRuns] = useState(false);
    const searchRef = useRef<HTMLInputElement>(null);
    const send = () => {
        const sent = ticks.next;
        ticks.drop(sent.map((p) => p.id));
        searchRef.current?.focus();
        void add(sent).then((r) => { if (!r.ok) ticks.merge(sent); });
    };
    return (
        <div className="flex flex-col gap-3" data-testid="teacher-picker">
            {teachers.length > 0 && (
                <ul className="flex flex-col divide-y divide-line-2 rounded-[9px] border border-line" aria-label="Who teaches it">
                    {teachers.map((p) => (
                        <li key={p.id} className="flex flex-col gap-2 px-3 py-1.5" data-testid="teacher">
                            <div className="flex items-center gap-3">
                                <PersonChip person={p} className="min-w-0 flex-1" />
                                {asking !== p.id && (
                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-label={`Remove ${p.name}`} onClick={() => { setAsking(p.id); setAlsoRuns(false); }}>
                                        Remove
                                    </ActionButton>
                                )}
                            </div>
                            {asking === p.id && (
                                <InlineAsk question={`Remove ${p.name}?`} confirmLabel="Remove" keepLabel="Keep them" tone="warn"
                                    consequence={(
                                        <label className="flex items-center gap-2">
                                            <input type="checkbox" checked={alsoRuns} onChange={(e) => setAlsoRuns(e.target.checked)} data-testid="teacher-remove-runs"
                                                className="h-4 w-4 flex-none accent-accent max-md:h-5 max-md:w-5" />
                                            {"Take them off this course's runs too"}
                                        </label>
                                    )}
                                    onConfirm={() => { setAsking(null); remove(p, alsoRuns); }} onKeep={() => setAsking(null)} />
                            )}
                        </li>
                    ))}
                </ul>
            )}
            <MemberTickList label="Add teachers" exclude={new Set(teachers.map((t) => t.id))} ticks={ticks} max={TEACHERS_MAX} prefix="teacher" searchRef={searchRef} canTeach={canTeach} />
            {ticks.next.length > 0 && (
                <ActionButton variant="primary" size="sm" className="self-start max-md:min-h-11" data-testid="teacher-add-ticked" onClick={send}>
                    {`Add ${n(ticks.next.length)}`}
                </ActionButton>
            )}
        </div>
    );
}

// ── The closing line: Archive or Restore, and Delete ────────────────────────────────────────────────────────────────

/**
 * Under the setup, one line: Archive this course (a manager's, asked in place under the warning tape; while a run is scheduled or under way, "Finish or cancel its runs
 * first." in place of its button) or Restore it, and Delete this course on a draft or an archived course (its staff's), asked in place, then back to Courses. Archive and
 * Restore spin until the read after them lands (the line then changes with the course), their refusals in the server's words in place, no toast. Delete is not through the
 * workspace's acts: its read after the write would ask for a course that is gone; its refusal is said in the ask, in the server's words.
 */
/** The closing line's two acts: quiet text in their warning hue, never a card's button. */
const CLOSING = 'text-[12.5px] font-semibold underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line max-md:min-h-11';

export function ClosingLine({ record, staff, canManage, reload }: { record: WorkspaceRecord; staff: CourseStaff; canManage: boolean; reload: () => void }) {
    const { rpcAction } = useData();
    const { openAcademy } = useNavActions();
    const acts = useWorkspaceAct(record, reload);
    // Archive takes Build out of edit, so a lesson body written and not saved would go with it: the workspace asks first.
    const { leave } = useUnsavedWork();
    const [asking, setAsking] = useState<'archive' | 'delete' | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const archiving = acts.busy('archive');
    const offer = archiveOffer(record.status, canManage, splitRuns(staff.runs.rows).live.length);
    const deletable = mayDelete(record.status);
    if (!offer && !deletable) return null;
    const archived = record.status === 'archived';
    const remove = async () => {
        if (deleting) return;
        setDeleting(true);
        setRefusal(null);
        try {
            await rpcAction('academy:delete_course', { courseId: record.id });
            setAsking(null);
            openAcademy('courses');
        } catch (err) {
            setRefusal(academyErrWords(err) ?? "That didn't go through. Try again.");
        } finally {
            setDeleting(false);
        }
    };
    const ask = (which: 'archive' | 'delete' | null) => { setAsking(which); setRefusal(null); };
    return (
        <div className="flex flex-col gap-2.5" data-testid="closing-line">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1">
                {offer === 'archive' && asking !== 'archive' && !archiving && (
                    <button type="button" className={cx(CLOSING, 'text-warn')} data-testid="archive" onClick={() => ask('archive')}>Archive this course</button>
                )}
                {offer === 'runs_open' && (
                    <p className="text-[12.5px] text-mute" data-testid="archive-runs-open">
                        <span className="font-semibold text-ink-2">Archive. </span>{ARCHIVE_RUNS_OPEN_WORDS}
                    </p>
                )}
                {offer === 'restore' && (
                    <span className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-mute">
                        {staff.restoresTo === 'published' ? 'Archived. It comes back published.' : 'Archived. It comes back as a draft.'}
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" data-testid="restore" loading={acts.busy('restore')}
                            onClick={() => { if (!acts.busy('restore')) void acts.run('restore', true, 'academy:set_course_archived', { courseId: record.id, archived: false }); }}>
                            Restore it
                        </ActionButton>
                        {acts.refusals.get('restore') && <span role="alert" className="text-risk" data-testid="restore-refusal">{acts.refusals.get('restore')}</span>}
                    </span>
                )}
                {deletable && asking !== 'delete' && (
                    <button type="button" className={cx(CLOSING, 'text-risk')} data-testid="delete-course" onClick={() => ask('delete')}>Delete this course</button>
                )}
            </div>
            {/* The ask stays drawn, Archive it spinning, until the read after the archive lands. */}
            {(asking === 'archive' || archiving) && offer === 'archive' && (
                <div className="overflow-hidden rounded-lg" data-testid="archive-ask">
                    <div aria-hidden="true" className="sf-tape sf-tape-warn h-1.5" data-testid="archive-tape" />
                    <InlineAsk
                        question="Archive this course?"
                        consequence="It leaves the catalogue and takes no new runs. Pending asks to join close, and a review it waits on stops."
                        confirmLabel="Archive it"
                        tone="warn"
                        className="rounded-t-none"
                        busy={archiving}
                        refusal={refusal}
                        onKeep={() => ask(null)}
                        onConfirm={() => {
                            if (archiving) return;
                            leave('phase', () => {
                                setRefusal(null);
                                void acts.run('archive', true, 'academy:set_course_archived', { courseId: record.id, archived: true })
                                    .then((r) => { if (r.ok) ask(null); else setRefusal(r.words); });
                            });
                        }}
                    />
                </div>
            )}
            {asking === 'delete' && deletable && (
                <div data-testid="delete-ask">
                    <InlineAsk
                        question="Delete this course?"
                        consequence={archived
                            ? 'The course, its outline, what it proves, its runs and who was on them go for good. This cannot be undone.'
                            : 'The course, its outline and what it proves go for good. This cannot be undone.'}
                        confirmLabel="Delete it"
                        busy={deleting}
                        refusal={refusal}
                        onKeep={() => ask(null)}
                        onConfirm={() => void remove()}
                    />
                </div>
            )}
        </div>
    );
}
