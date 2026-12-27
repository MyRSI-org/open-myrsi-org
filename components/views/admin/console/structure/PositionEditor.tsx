import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useHoldsInput } from '../../../../shared/ui/surface/heldInput';
import type { PositionRequirementsPreview, StructurePositionRow, StructureRankRow, StructureUnitRow } from '../../../../../types';
import type { PositionRequirement } from '../../../../../lib/structure/requirements';
import { POSITION_DESCRIPTION_MAX, POSITION_NAME_MAX, POSITION_REQUIREMENTS_MAX } from '../../../../../lib/structure/requirements';
import { POSITION_ADVERTISE, type PositionAdvertise } from '../../../../../lib/peopleOps';
import { POSITION_WANT_MAX } from '../../../../../lib/vacancies';
import { ActionButton, Banner, Field, MemberChip, MonoLabel, Panel, Popover, Select, TextArea, TextInput } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { SKELETON_DELAY_MS } from '../../../../shared/ui/surface/useShownAfter';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import AddAnother from './AddAnother';
import { useMounted } from './useStillHere';
import { NotReread } from './saveQueue';
import { structureSaves } from './structureSaves';
import {
    ADVERTISE_WORDS, BAR_CHANGE_TITLE, advertisedWhere, barChangeKind, belowSentence, codeOf, grouped, landPreview, meetingSentence, plural,
    refusalWords, requirementLabel, requirementValueKey, sameRequirements, unitTreeRows, vacancySentence, EM_SPACE,
} from './structureModel';

/** 7a's advertise choices, as the control says them. */
const ADVERTISE_CHOICES: Readonly<Record<PositionAdvertise, string>> = Object.freeze({
    none: 'Hidden', internal: 'Internally', external: 'Externally', both: 'Both',
});
const WANT_WORDS = `Want: 1 to ${POSITION_WANT_MAX}, or empty for no cap.`;
/** The WANT field's text as a number: '' is no cap (null); anything else not a whole 1 to the cap is undefined. */
function wantOf(text: string): number | null | undefined {
    const t = text.trim();
    if (t === '') return null;
    if (!/^[0-9]{1,3}$/.test(t)) return undefined;
    const n = Number(t);
    return n >= 1 && n <= POSITION_WANT_MAX ? n : undefined;
}

/**
 * 2d's editor: a position as a row of requirements — its name, the unit it sits in, the minimum rank it advises, the
 * certifications it asks for, and its description — with the consequence of a changed bar worked out on the server
 * BEFORE the save (`admin:preview_position_requirements`): who it leaves below the bar, named, and that they keep the
 * position; how many members HR would rank as meeting it. Advice, never a refusal: nothing here stops a save because
 * people fall short, and no sentence says the seat is withheld from anybody.
 *
 * A changed requirement list is a compare-and-set: the save sends the list as it stood when this editor first changed
 * it (`baseRequirements`), and a 409 STALE_LIST — someone else changed it meanwhile — reads the position again and says so
 * in words. A field shows the position as the server has it until it is changed here (another admin's change lands while
 * the editor is open, so the advice is worked out for the bar the save will make), and only the fields changed here are
 * sent: another editor's unit or rank is never overwritten by a stale screen.
 */
export interface PositionEditorProps {
    mode: 'create' | 'edit';
    row: StructurePositionRow | null;
    units: readonly StructureUnitRow[];
    ladder: readonly StructureRankRow[];
    certificationNames: ReadonlyMap<number, string>;
    specialisationNames: ReadonlyMap<number, string>;
    /** The HR module is on: the consequence names HR's ranking; off, it says only what the bar advises. */
    hrOn: boolean;
    /** The server's answer may say "listed in HR" (hr:view with HR on). */
    listingsShown: boolean;
    preview: (proposed: { unitId: number | null; minRankId: number | null; requirements: PositionRequirement[] }) => Promise<unknown>;
    /** Sends the fields; throws a refusal (409 STALE_LIST and the rest) for the editor to say. */
    save: (fields: Record<string, unknown>, there: () => boolean) => Promise<void>;
    /** A new position goes out behind the page: drawn at once, nothing waited for. `another` keeps this editor for the next. */
    create: (fields: Record<string, unknown>, another: boolean) => void;
    /** What a refused save had typed (a new position, or a change this editor did not send itself), by its refusal. */
    draft: { id: number; edits: Record<string, unknown> } | null;
    /** How the saves are going, said in here while a new position follows a new position. */
    report: React.ReactNode;
    /** A change to it refused while this editor was closed. */
    refused: React.ReactNode;
    onCancel: () => void;
    onDelete: () => void;
    /** Its delete is out: the editor stays until the server has answered. */
    deleting: boolean;
    deleteError: string | null;
    onOpenRoster: (() => void) | null;
}

const STALE_WORDS = 'The requirements were changed by someone else and have been reloaded. Review and save again.';
const NAMED_SHOWN = 2;

type PreviewState = { key: string; state: 'loading' } | { key: string; state: 'ok'; data: PositionRequirementsPreview } | { key: string; state: 'error' };

/** A field changed in this editor; null = untouched (it shows the position as the server has it now). */
type Changed<T> = { value: T } | null;

export default function PositionEditor(props: PositionEditorProps) {
    const { mode, row, units, ladder, certificationNames, specialisationNames, hrOn, listingsShown, onCancel, onDelete, deleting, deleteError, onOpenRoster } = props;
    // The position as the server has it now (the newest read) — what an untouched field shows and what the advice and the
    // save compare against. A new position starts empty.
    const current = {
        name: row?.name ?? '',
        description: row?.description ?? '',
        unitId: row?.unitId ?? null,
        minRankId: row?.minRankId ?? null,
        requirements: row?.requirements ?? [],
        want: row?.want ?? null,
        advertise: row?.advertise ?? 'none',
    };
    const mounted = useMounted();
    const [nameEdit, setNameEdit] = useState<Changed<string>>(null);
    // WANT as typed (the field's text) and where its vacancies are advertised.
    const [wantEdit, setWantEdit] = useState<Changed<string>>(null);
    const [advertiseEdit, setAdvertiseEdit] = useState<Changed<PositionAdvertise>>(null);
    const [descriptionEdit, setDescriptionEdit] = useState<Changed<string>>(null);
    const [unitEdit, setUnitEdit] = useState<Changed<number | null>>(null);
    const [rankEdit, setRankEdit] = useState<Changed<number | null>>(null);
    // The requirement list changed here, with the list it was changed FROM (the compare-and-set's base).
    const [requirementsEdit, setRequirementsEdit] = useState<{ draft: PositionRequirement[]; base: PositionRequirement[] } | null>(null);
    // What was refused goes back in the fields, under anything typed since, whenever its refusal arrives.
    const [given, setGiven] = useState<number | null>(null);
    if (props.draft !== null && props.draft.id !== given) {
        const { id, edits: values } = props.draft;
        setGiven(id);
        const back = <T,>(key: string, of: (v: unknown) => T) => (prev: Changed<T>): Changed<T> => prev ?? (key in values ? { value: of(values[key]) } : null);
        const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
        const idOr = (v: unknown): number | null => (typeof v === 'number' ? v : null);
        setNameEdit(back('name', text));
        setWantEdit(back('want', text));
        setAdvertiseEdit(back('advertise', (v) => v as PositionAdvertise));
        setDescriptionEdit(back('description', text));
        setUnitEdit(back('unitId', idOr));
        setRankEdit(back('minRankId', idOr));
        const list = values.requirements as PositionRequirement[] | undefined;
        if (list && (mode === 'edit' || list.length > 0)) setRequirementsEdit((prev) => prev ?? { draft: list, base: (values.baseRequirements as PositionRequirement[] | undefined) ?? [] });
    }
    const [another, setAnother] = useState(false);
    const nameRef = useRef<HTMLInputElement>(null);
    const [saving, setSaving] = useState(false);
    useHoldsInput(!saving && (nameEdit !== null || wantEdit !== null || advertiseEdit !== null || descriptionEdit !== null || unitEdit !== null || rankEdit !== null || requirementsEdit !== null));
    const [error, setError] = useState<string | null>(null);
    const [stale, setStale] = useState<string | null>(null);
    const [addOpen, setAddOpen] = useState(false);
    const [allNamed, setAllNamed] = useState(false);
    const [preview, setPreview] = useState<PreviewState | null>(null);
    const [previewTick, setPreviewTick] = useState(0);

    const name = nameEdit ? nameEdit.value : current.name;
    const description = descriptionEdit ? descriptionEdit.value : current.description;
    const unitId = unitEdit ? unitEdit.value : current.unitId;
    const minRankId = rankEdit ? rankEdit.value : current.minRankId;
    const requirements = requirementsEdit ? requirementsEdit.draft : current.requirements;
    const currentWantText = current.want === null ? '' : String(current.want);
    const wantText = wantEdit ? wantEdit.value : currentWantText;
    const want = wantOf(wantText);
    const advertise = advertiseEdit ? advertiseEdit.value : current.advertise;
    const setWantText = (v: string) => setWantEdit(v === currentWantText ? null : { value: v });
    const setAdvertise = (v: PositionAdvertise) => setAdvertiseEdit(v === current.advertise ? null : { value: v });

    // A value set back to what the server has is untouched again (it follows the server from then on).
    const setName = (v: string) => setNameEdit(v === current.name ? null : { value: v });
    const setDescription = (v: string) => setDescriptionEdit(v === current.description ? null : { value: v });
    const setUnitId = (v: number | null) => setUnitEdit(v === current.unitId ? null : { value: v });
    const setMinRankId = (v: number | null) => setRankEdit(v === current.minRankId ? null : { value: v });
    const setRequirements = (next: (prev: PositionRequirement[]) => PositionRequirement[]) => {
        const base = requirementsEdit ? requirementsEdit.base : current.requirements;
        const draft = next(requirements);
        setRequirementsEdit(sameRequirements(draft, base) ? null : { draft, base });
    };

    const tree = useMemo(() => unitTreeRows(units), [units]);
    const place = useMemo(() => new Map(ladder.map((r, i) => [r.id, i])), [ladder]);
    const rankName = (id: number | null) => (id === null ? 'Any rank' : ladder.find((r) => r.id === id)?.name ?? 'Rank');
    const names = { certifications: certificationNames, specialisations: specialisationNames };

    const currentBar = { unitId: current.unitId, minRankId: current.minRankId, requirements: current.requirements };
    const draftBar = { unitId, minRankId, requirements };
    const barKey = JSON.stringify([unitId, minRankId, requirements.map(requirementValueKey).sort()]);
    const barMoved = mode === 'edit' && row !== null
        && (unitId !== current.unitId || minRankId !== current.minRankId || !sameRequirements(requirements, current.requirements));

    // The consequence is the server's, worked out for the bar as it stands, a moment after it stops changing.
    const previewRef = useRef(props.preview);
    useEffect(() => { previewRef.current = props.preview; });
    useEffect(() => {
        if (!barMoved) return undefined;
        let cancelled = false;
        const key = barKey;
        const proposed = { unitId, minRankId, requirements };
        const timer = setTimeout(() => {
            setPreview({ key, state: 'loading' });
            previewRef.current(proposed).then(
                (raw) => { if (!cancelled) { const data = landPreview(raw); setPreview(data ? { key, state: 'ok', data } : { key, state: 'error' }); } },
                () => { if (!cancelled) setPreview({ key, state: 'error' }); },
            );
        }, 250);
        return () => { cancelled = true; clearTimeout(timer); };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the bar's value (barKey), not the arrays' identity
    }, [barKey, barMoved, previewTick]);
    const shown = barMoved && preview?.key === barKey ? preview : barMoved ? { key: barKey, state: 'loading' as const } : null;

    const available = [...certificationNames.entries()]
        .filter(([id]) => !requirements.some((r) => r.kind === 'certification' && r.certificationId === id))
        .sort((a, b) => a[1].localeCompare(b[1]));

    const submit = async (more = false) => {
        const trimmed = name.trim();
        if (trimmed === '') { setError('Name required.'); return; }
        if (want === undefined) { setError(WANT_WORDS); return; }
        let fields: Record<string, unknown>;
        if (mode === 'create') {
            fields = { name: trimmed, description: description.trim() || null, unitId, minRankId, requirements };
            if (want !== null) fields.want = want;
            if (advertise !== 'none') fields.advertise = advertise;
            setError(null);
            props.create(fields, more);
            if (!more) return;
            // The next one sits in the same unit, under the same bar, until that is changed: a run of them usually does.
            setAnother(true);
            setNameEdit(null);
            setDescriptionEdit(null);
            nameRef.current?.focus();
            return;
        } else {
            // Only what was changed HERE, and only where it differs from the server's position now.
            fields = {};
            if (nameEdit && trimmed !== current.name) fields.name = trimmed;
            if (descriptionEdit && description.trim() !== current.description.trim()) fields.description = description.trim() || null;
            if (unitEdit && unitId !== current.unitId) fields.unitId = unitId;
            if (rankEdit && minRankId !== current.minRankId) fields.minRankId = minRankId;
            if (wantEdit && want !== current.want) fields.want = want;
            if (advertiseEdit && advertise !== current.advertise) fields.advertise = advertise;
            if (requirementsEdit && !sameRequirements(requirementsEdit.draft, current.requirements)) {
                fields.requirements = requirementsEdit.draft;
                fields.baseRequirements = requirementsEdit.base;
            }
            if (Object.keys(fields).length === 0) { onCancel(); return; }
        }
        setSaving(true);
        setError(null);
        setStale(null);
        try {
            await props.save(fields, mounted);
        } catch (err) {
            if (codeOf(err) === 'STALE_LIST') {
                // Someone else changed the list: this editor's change to it is dropped, and the list shows the server's
                // again once it is read (both the draft and the base, so the next save compares against what is shown).
                // The queue is reading it now, and sends nothing before it has.
                setStale(err instanceof NotReread ? err.message : STALE_WORDS);
                setRequirementsEdit(null);
                await structureSaves.landed();
            } else {
                setError(refusalWords(err, 'Position not saved. Try again.'));
            }
        } finally {
            setSaving(false);
        }
    };

    const kind = barMoved ? barChangeKind(currentBar, draftBar, (id) => place.get(id)) : null;
    const onlyRank = kind === 'raise_rank' || kind === 'lower_rank';
    const data = shown?.state === 'ok' ? shown.data : null;
    const named = data ? (allNamed ? data.belowAfter.named : data.belowAfter.named.slice(0, NAMED_SHOWN)) : [];
    const unnamed = data ? data.belowAfter.count - named.length : 0;

    const blockedBy = mode === 'edit' && row
        ? [row.holders > 0 ? `${plural(row.holders, 'member holds', 'members hold')} ${row.name}` : null,
            row.listedInHr === true ? 'an open listing in Openings names it' : null].filter((x): x is string => x !== null)
        : [];

    return (
        <form
            className="flex flex-col gap-4 py-1"
            onSubmit={(e) => { e.preventDefault(); void submit(another); }}
            aria-label={mode === 'create' ? 'New position' : `Editing ${row?.name ?? 'position'}`}
            data-testid="position-editor"
        >
            <MonoLabel as="div" size="sm" tone="accent" weight="bold">{mode === 'create' ? 'New position' : `Editing · ${row?.name ?? ''}`}</MonoLabel>
            <div className="@container">
                <div className="grid gap-5 @[760px]:grid-cols-[minmax(0,1fr)_minmax(280px,340px)]">
                    <div className="flex min-w-0 flex-col gap-4">
                        {another && props.report}
                        {props.refused}
                        {error && <Banner tone="risk" variant="boxed"
                            title={error} />}
                        {stale && <Banner tone="warn" variant="boxed"
                            title={stale} />}
                        <Field label="Name" required>
                            <TextInput ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} maxLength={POSITION_NAME_MAX} autoComplete="off" />
                        </Field>
                        <div className="grid gap-4 @[520px]:grid-cols-2">
                            <Field label="Unit">
                                <Select value={unitId === null ? '' : String(unitId)} onChange={(e) => setUnitId(e.target.value ? Number(e.target.value) : null)}>
                                    <option value="">No unit</option>
                                    {tree.map((t) => <option key={t.unit.id} value={t.unit.id}>{`${EM_SPACE.repeat(t.depth)}${t.unit.name}`}</option>)}
                                </Select>
                            </Field>
                            <Field label="Minimum rank">
                                <Select value={minRankId === null ? '' : String(minRankId)} onChange={(e) => setMinRankId(e.target.value ? Number(e.target.value) : null)}>
                                    <option value="">Any rank</option>
                                    {ladder.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                                </Select>
                            </Field>
                        </div>
                        <div className="grid gap-4 @[520px]:grid-cols-[120px_minmax(0,1fr)]">
                            <Field label="Want" error={want === undefined ? WANT_WORDS : undefined} hint={want === undefined ? undefined : 'Empty for no cap.'}>
                                <TextInput
                                    inputMode="numeric"
                                    autoComplete="off"
                                    maxLength={3}
                                    placeholder="No cap"
                                    value={wantText}
                                    onChange={(e) => setWantText(e.target.value)}
                                    className="tabular-nums"
                                />
                            </Field>
                            <Field label="Advertise its vacancies">
                                {/* Four choices: the kit's select (a Segmented stops at three). */}
                                <Select value={advertise} onChange={(e) => setAdvertise(e.target.value as PositionAdvertise)}>
                                    {POSITION_ADVERTISE.map((k) => <option key={k} value={k}>{ADVERTISE_CHOICES[k]}</option>)}
                                </Select>
                            </Field>
                        </div>
                        <Field label="Required certifications" control={false} hint="Used to rank candidates. Not enforced.">
                            <ul className="flex flex-wrap items-center gap-2" data-testid="position-requirements">
                                {requirements.map((r) => {
                                    const label = requirementLabel(r, names);
                                    return (
                                        <li key={requirementValueKey(r)} className="flex items-center gap-1 rounded-full border border-line bg-well py-1 pl-3 pr-1 text-[12.5px] text-ink">
                                            <span>{label}</span>
                                            <button
                                                type="button"
                                                onClick={() => setRequirements((prev) => prev.filter((x) => requirementValueKey(x) !== requirementValueKey(r)))}
                                                aria-label={`Remove ${label}`}
                                                className="flex size-6 items-center justify-center rounded-full text-faint hover:bg-ghost hover:text-ink max-md:size-9 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                            >
                                                <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />
                                            </button>
                                        </li>
                                    );
                                })}
                                {available.length > 0 && requirements.length < POSITION_REQUIREMENTS_MAX && (
                                    <li>
                                        <Popover
                                            label="Add certification"
                                            role="menu"
                                            open={addOpen}
                                            onOpenChange={setAddOpen}
                                            className="max-h-[280px] w-60 overflow-y-auto"
                                            trigger={(p) => (
                                                <button
                                                    type="button"
                                                    {...p}
                                                    className="flex items-center gap-1.5 rounded-full border border-dashed border-line-strong px-3 py-1 text-[12.5px] text-mute hover:border-accent-line hover:text-ink max-md:min-h-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                                >
                                                    <i className="fa-solid fa-plus text-[9px]" aria-hidden="true" />
                                                    Add
                                                </button>
                                            )}
                                        >
                                            <ul className="flex flex-col">
                                                {available.map(([id, label]) => (
                                                    <li key={id}>
                                                        <button
                                                            type="button"
                                                            role="menuitem"
                                                            onClick={() => { setAddOpen(false); setRequirements((prev) => [...prev, { kind: 'certification', certificationId: id }]); }}
                                                            className="flex w-full min-h-9 items-center rounded-md px-2 text-left text-[13px] text-ink-2 hover:bg-ghost hover:text-ink max-md:min-h-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                                        >
                                                            {label}
                                                        </button>
                                                    </li>
                                                ))}
                                            </ul>
                                        </Popover>
                                    </li>
                                )}
                                {requirements.length === 0 && available.length === 0 && <li className="text-[12.5px] text-faint">No certifications</li>}
                            </ul>
                        </Field>
                        <Field label="Description · shown in Openings">
                            <TextArea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={POSITION_DESCRIPTION_MAX} />
                        </Field>
                    </div>
                    <div className="flex min-w-0 flex-col gap-3">
                        {/* 7a: the holders and the number wanted, the vacancy it makes, and where it is advertised. */}
                        <Panel padding="sm" data-testid="position-vacancy">
                            <MonoLabel as="div" size="xs" tone="faint" weight="bold">
                                {`${plural(row?.holders ?? 0, 'holder', 'holders')} · ${want === null || want === undefined ? 'no cap' : `want ${grouped(want)}`}`}
                            </MonoLabel>
                            {want !== undefined && (
                                <p className="mt-2 text-[12.5px] leading-[1.55] text-ink-2" data-testid="position-vacancy-line">{vacancySentence(want, row?.holders ?? 0)}</p>
                            )}
                            <ul className="mt-2.5 flex flex-col gap-1.5 border-t border-line-2 pt-2.5" aria-label={`Listed in: ${ADVERTISE_WORDS[advertise]}`}>
                                {advertisedWhere(advertise).map((w) => (
                                    <li key={w.key} className={cx('flex items-start gap-2 text-[12.5px] leading-[1.45]', w.on ? 'text-ink-2' : 'text-faint')} data-shown={w.on || undefined}>
                                        <i className={cx('fa-solid mt-0.5 w-3 text-[10px]', w.on ? 'fa-check text-ok' : 'fa-minus')} aria-hidden="true" />
                                        <span>{w.on ? w.label : `Not on ${w.key === 'public' ? 'public Openings' : w.label}`}</span>
                                    </li>
                                ))}
                            </ul>
                        </Panel>
                        {shown && kind && (
                            <Panel tone={data && data.belowAfter.count > 0 ? 'warn' : 'default'} padding="sm" className="animate-rise" data-testid="position-consequence">
                                <div aria-live="polite">
                                    <MonoLabel as="div" size="xs" tone={data && data.belowAfter.count > 0 ? 'warn' : 'faint'} weight="bold">{BAR_CHANGE_TITLE[kind]}</MonoLabel>
                                    {shown.state === 'loading' && <ConsoleSkeleton rows={2} label="Loading impact" delay={SKELETON_DELAY_MS} className="mt-2" />}
                                    {shown.state === 'error' && (
                                        <p className="mt-2 text-[12.5px] text-mute">
                                            Couldn’t load the impact.{' '}
                                            <button type="button" className="font-semibold text-accent hover:text-accent-hover" onClick={() => { setPreview(null); setPreviewTick((t) => t + 1); }}>Try again</button>
                                        </p>
                                    )}
                                    {data && (
                                        <>
                                            <p className="mt-2 text-[12.5px] leading-[1.55] text-ink-2" data-testid="consequence-below">
                                                {belowSentence(data, onlyRank ? { from: rankName(current.minRankId), to: rankName(minRankId) } : null)}
                                            </p>
                                            {named.length > 0 && (
                                                <ul className="mt-2.5 flex flex-wrap items-center gap-1.5" data-testid="consequence-named">
                                                    {named.map((p) => (
                                                        <li key={p.id} className="flex min-w-0 max-w-full items-center rounded-full border border-line bg-panel py-1 pl-1.5 pr-3">
                                                            <MemberChip userId={p.id} person={{ id: p.id, name: p.name }} density="inline" />
                                                        </li>
                                                    ))}
                                                    {!allNamed && data.belowAfter.named.length > NAMED_SHOWN && (
                                                        <li>
                                                            <button type="button" onClick={() => setAllNamed(true)} className="rounded-full px-2 py-1 text-[12px] text-mute hover:text-ink max-md:min-h-11">
                                                                {`+${grouped(data.belowAfter.named.length - NAMED_SHOWN + data.belowAfter.more)} more`}
                                                            </button>
                                                        </li>
                                                    )}
                                                    {allNamed && unnamed > 0 && <li className="px-2 text-[12px] text-mute">{`and ${grouped(unnamed)} more`}</li>}
                                                </ul>
                                            )}
                                            <p className="mt-3 border-t border-line-2 pt-3 text-[12.5px] leading-[1.55] text-ink-2" data-testid="consequence-meeting">
                                                {meetingSentence(data, hrOn)}
                                            </p>
                                        </>
                                    )}
                                </div>
                            </Panel>
                        )}
                        <div className="flex flex-wrap gap-2">
                            {mode === 'create' ? <AddAnother one="Save position" repeating={another} onClose={onCancel} onCreate={(more) => { void submit(more); }} /> : (
                                <>
                                    <ActionButton type="submit" loading={saving} className="min-w-[160px] flex-1 max-md:min-h-11">Save position</ActionButton>
                                    <ActionButton variant="ghost" onClick={onCancel} className="max-md:min-h-11">Cancel</ActionButton>
                                </>
                            )}
                        </div>
                        {mode === 'edit' && row && (
                            <div className="mt-1 border-t border-line-2 pt-3" data-testid="position-delete">
                                {blockedBy.length > 0 ? (
                                    <p className="text-[12px] leading-[1.5] text-mute">
                                        <strong className="font-semibold text-ink-2">Delete is blocked:</strong>
                                        {` ${blockedBy.join(' and ')}. ${row.holders > 0 && row.listedInHr === true ? 'Move holders and close the listing first.' : row.holders > 0 ? 'Move them first.' : 'Close the listing in People Ops first.'}`}
                                        {onOpenRoster && row.holders > 0 && (
                                            <>
                                                {' '}
                                                <button type="button" onClick={onOpenRoster} className="font-semibold text-accent hover:text-accent-hover">Roster</button>
                                            </>
                                        )}
                                    </p>
                                ) : (
                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                                        <ActionButton variant="danger" size="sm" loading={deleting} onClick={onDelete} className="max-md:min-h-11">Delete position</ActionButton>
                                        <span className="text-[12px] text-faint">
                                            {listingsShown ? 'Members’ records keep its name.' : 'Members’ records keep its name. Can’t be deleted while a listing is open.'}
                                        </span>
                                    </div>
                                )}
                                {deleteError && <p role="alert" className={cx('mt-2 text-[12.5px] text-risk')}>{deleteError}</p>}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </form>
    );
}
