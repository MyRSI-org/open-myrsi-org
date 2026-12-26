import React, { useMemo, useState } from 'react';
import { useData } from '../../../../../../contexts/DataContext';
import { useNotification } from '../../../../../../contexts/NotificationContext';
import type { GovOffice, GovStructure } from '../../../../../../lib/governmentReads';
import { ActionButton, Banner, Field, Modal, Select, Switch, TextArea, TextInput } from '../../../../../shared/ui';
import { useDiscardQuestion } from '../../../../../shared/useDiscardQuestion';
import ChoiceCard from '../../../../../shared/ui/surface/ChoiceCard';
import { landOffice } from '../../../../government/office/officeRecordModel';
import { BlockSkeleton, Unavailable } from '../../../../government/shell/states';
import { useGovRead } from '../../../../government/shell/useGovRead';
import { refusalWords } from '../structureModel';
import { FILL_METHODS, NO_GLYPH, NO_POWERS, POWERS, fillOf, glyphChoices, hasPower, type FillMethod, type Powers } from './governmentConsoleModel';

/**
 * An office, made or changed: its name, its branch, its duty, how it is filled, how many seats, the term, its glyph and its SEAT POWERS. Never
 * the permissions an office names: those are the "What offices carry" page's, so this form sends no `permissionsGranted` (gov:create_position
 * writes none, and gov:update_position leaves the stored list as it is when the key is absent), and never the retired `gov:elected_official`. An
 * edit reads the office strictly first (`gov_office`) and sends only what changed; every refusal (022's seat rules, a cut below the live seats,
 * a branch abolished in between) is the server's words, here, with the form left open. Seats and the term are checked here only when they are
 * new or changed: an office stored outside those bounds (v15 took any) still saves a rename. No place is sent for a new office: the server puts
 * it after the last office of the branch it goes into.
 */
export type OfficeFormTarget = { mode: 'create'; branchId: number | null } | { mode: 'edit'; id: number };

interface OfficeFormProps {
    target: OfficeFormTarget;
    structure: GovStructure;
    onClose: () => void;
    onSaved: (id: number | null) => void | Promise<void>;
}

interface Draft {
    name: string;
    branchId: number | null;
    description: string;
    fill: FillMethod;
    seats: string;
    termDays: string;
    icon: string;
    powers: Powers;
}

const NAME_MAX = 100;
const DESCRIPTION_MAX = 2000;
const SEATS_MAX = 100;
const TERM_MAX = 3650;

const draftOf = (o: GovOffice | null, branchId: number | null): Draft => (o
    ? {
        name: o.office.name,
        branchId: o.office.branch && !o.office.branch.abolished ? o.office.branch.id : null,
        description: o.office.description ?? '',
        fill: fillOf(o.office.fillMethod),
        seats: String(o.office.maxHolders),
        termDays: o.office.termLengthDays ? String(o.office.termLengthDays) : '',
        icon: o.office.icon ?? '',
        // A power the read did not carry reads as not held (the server's flags are booleans).
        powers: { ...NO_POWERS, ...o.carries.powers },
    }
    : { name: '', branchId, description: '', fill: 'Appointed', seats: '1', termDays: '', icon: '', powers: { ...NO_POWERS } });

export default function OfficeForm(props: OfficeFormProps) {
    const id = props.target.mode === 'edit' ? props.target.id : null;
    const land = useMemo(() => (raw: unknown) => (id === null ? null : landOffice(raw, id)), [id]);
    const read = useGovRead<GovOffice>(id === null ? null : `gov_office&id=${id}`, land, () => false);
    if (props.target.mode === 'create') return <Form {...props} office={null} />;
    if (read.state.status === 'ok' && read.state.data.office.state === 'abolished') {
        return (
            <Modal open onClose={props.onClose} title="Edit the office" size="standard">
                <p className="text-[13.5px] text-ink-2">This office was abolished. It stays on the record and seats nobody.</p>
            </Modal>
        );
    }
    if (read.state.status !== 'ok') {
        return (
            <Modal open onClose={props.onClose} title="Edit the office" size="standard">
                {read.state.status === 'loading'
                    ? <BlockSkeleton rows={4} label="Reading the office" />
                    : read.state.status === 'gone'
                        ? <p className="text-[13.5px] text-ink-2" role="status">That office is no longer in the government.</p>
                        : <Unavailable words="The office couldn't be read." onRetry={() => void read.reload()} />}
            </Modal>
        );
    }
    return <Form key={read.state.data.office.id} {...props} office={read.state.data} />;
}

function Form({ target, structure, onClose, onSaved, office }: OfficeFormProps & { office: GovOffice | null }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const start = useMemo(() => draftOf(office, target.mode === 'create' ? target.branchId : null), [office, target]);
    const [d, setD] = useState<Draft>(start);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const put = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

    const seats = Number(d.seats.trim());
    const term = d.termDays.trim() === '' ? null : Number(d.termDays.trim());
    // Checked only when new or changed: a stored value outside the bounds is the office's own, and a rename still saves.
    const seatsChanged = !office || d.seats.trim() !== start.seats.trim();
    const termChanged = !office || d.termDays.trim() !== start.termDays.trim();
    const problems = {
        name: d.name.trim() === '' ? 'An office needs a name.' : null,
        seats: seatsChanged && (d.seats.trim() === '' || !Number.isInteger(seats) || seats < 1 || seats > SEATS_MAX) ? `From 1 to ${SEATS_MAX} seats.` : null,
        term: termChanged && term !== null && (!Number.isInteger(term) || term < 1 || term > TERM_MAX) ? `From 1 to ${TERM_MAX} days, or leave it empty.` : null,
    };
    const [tried, setTried] = useState(false);
    const glyphs = useMemo(() => glyphChoices(d.icon), [d.icon]);

    const changes = (): Record<string, unknown> => {
        const all: Record<string, unknown> = {
            name: d.name.trim(),
            branchId: d.branchId,
            description: d.description.trim(),
            fillMethod: d.fill,
            maxHolders: seats,
            termLengthDays: term,
            icon: d.icon,
            canProposeLegislation: d.powers.propose,
            canVoteLegislation: d.powers.vote,
            canVetoLegislation: d.powers.veto,
            canCallElections: d.powers.call,
            canIssueOrders: d.powers.issue,
            canJudge: d.powers.judge,
        };
        if (!office) return all;
        const before: Record<string, unknown> = {
            name: start.name.trim(), branchId: start.branchId, description: start.description.trim(), fillMethod: start.fill,
            maxHolders: Number(start.seats), termLengthDays: start.termDays.trim() === '' ? null : Number(start.termDays), icon: start.icon,
            canProposeLegislation: start.powers.propose, canVoteLegislation: start.powers.vote, canVetoLegislation: start.powers.veto,
            canCallElections: start.powers.call, canIssueOrders: start.powers.issue, canJudge: start.powers.judge,
        };
        return Object.fromEntries(Object.entries(all).filter(([k, v]) => !Object.is(v, before[k])));
    };

    const save = async () => {
        setTried(true);
        if (problems.name || problems.seats || problems.term) return;
        const patch = changes();
        if (office && Object.keys(patch).length === 0) { onClose(); return; }
        setSaving(true);
        setError(null);
        try {
            if (office) {
                await rpcAction('gov:update_position', { positionId: office.office.id, updates: patch });
                addToast(`Saved ${d.name.trim()}`, null, '', { variant: 'success' });
                await onSaved(office.office.id);
            } else {
                const made = await rpcAction('gov:create_position', { positionData: patch }) as { id?: unknown } | null;
                addToast(`Created ${d.name.trim()}`, null, '', { variant: 'success' });
                await onSaved(typeof made?.id === 'number' ? made.id : null);
            }
        } catch (err) {
            setError(refusalWords(err, 'The office was not saved. Try again.'));
        } finally {
            setSaving(false);
        }
    };

    const fillSentence = FILL_METHODS.find((f) => f.value === d.fill)?.sentence;
    return (
        <Modal
            open
            onClose={onClose}
            title={office ? `Edit ${office.office.name}` : 'New office'}
            eyebrow={office ? 'Office' : undefined}
            size="wide"
            dirty={JSON.stringify(d) !== JSON.stringify(start)}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void save(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} className="max-md:min-h-11">Cancel</ActionButton>
                    <ActionButton type="submit" loading={saving} className="max-md:min-h-11" data-testid="office-form-save">{office ? 'Save the office' : 'Create the office'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5" data-testid="office-form">
                <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_240px]">
                    <Field label="Name" required error={tried ? problems.name : null}>
                        <TextInput value={d.name} onChange={(e) => put('name', e.target.value)} maxLength={NAME_MAX} placeholder="Treasurer" autoComplete="off" data-testid="office-form-name" />
                    </Field>
                    <Field label="Branch">
                        <Select value={d.branchId === null ? '' : String(d.branchId)} onChange={(e) => put('branchId', e.target.value === '' ? null : Number(e.target.value))} data-testid="office-form-branch">
                            <option value="">No branch</option>
                            {structure.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                        </Select>
                    </Field>
                </div>
                <Field label="Duty" hint="What the office is for, in a sentence or two. Members read it on the office's page.">
                    <TextArea value={d.description} onChange={(e) => put('description', e.target.value)} maxLength={DESCRIPTION_MAX} rows={3} data-testid="office-form-duty" />
                </Field>
                <ChoiceCard
                    name="office-fill"
                    legend="How it is filled"
                    legendStyle="label"
                    variant="chip"
                    chipCase="sentence"
                    options={FILL_METHODS.map((f) => ({ value: f.value, title: f.label }))}
                    value={d.fill}
                    onChange={(v) => put('fill', v)}
                />
                {fillSentence && <p className="-mt-3 text-[12.5px] text-mute">{fillSentence}</p>}
                <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Seats" error={tried ? problems.seats : null} hint="How many members can hold it at once.">
                        <TextInput inputMode="numeric" autoComplete="off" value={d.seats} onChange={(e) => put('seats', e.target.value)} data-testid="office-form-seats" />
                    </Field>
                    <Field label="Term in days" error={tried ? problems.term : null} hint="Leave it empty for no fixed term.">
                        <TextInput inputMode="numeric" autoComplete="off" value={d.termDays} onChange={(e) => put('termDays', e.target.value)} data-testid="office-form-term" />
                    </Field>
                </div>
                <fieldset className="min-w-0 border-0 p-0" data-testid="office-form-powers">
                    <legend className="mb-1 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint">Seat powers</legend>
                    <p className="mb-1 text-[12.5px] leading-[1.5] text-mute">What a member in this seat may do in Government.</p>
                    <div className="divide-y divide-line-2">
                        {POWERS.map((pw) => (
                            <Switch key={pw.key} className="py-2.5" label={pw.label} hint={pw.hint} checked={d.powers[pw.key]} onChange={(next) => put('powers', { ...d.powers, [pw.key]: next })} data-power={pw.key} />
                        ))}
                    </div>
                    {/* Turning judging off releases this office's holders from the benches of cases being heard (the server
                        redraws each), so the form says so before Save. */}
                    {start.powers.judge && !d.powers.judge && office && (
                        <p className="mt-2 text-[12.5px] leading-[1.5] text-warn" data-testid="office-form-judge-off">
                            Its holders leave the bench of any case being heard, and each of those cases draws again.
                        </p>
                    )}
                    {hasPower(d.powers) && (
                        <p className="mt-2 text-[12.5px] leading-[1.5] text-ink-2" data-testid="office-form-apex">
                            {d.fill === 'Elected'
                                ? 'Members fill it by election. Only a government administrator seats someone here by hand.'
                                : `Only a government administrator seats someone here. It can't be filled by an election while it is ${d.fill}.`}
                        </p>
                    )}
                </fieldset>
                <ChoiceCard
                    name="office-glyph"
                    legend="Icon"
                    legendStyle="label"
                    variant="chip"
                    chipCase="sentence"
                    options={glyphs.map((g) => ({ ...g, title: g.icon ? <span className="sr-only">{g.title}</span> : g.title }))}
                    value={d.icon || NO_GLYPH}
                    onChange={(v) => put('icon', v === NO_GLYPH ? '' : v)}
                />
                {error && <Banner tone="risk" variant="boxed" title={error} data-testid="office-form-error" />}
            </div>
        </Modal>
    );
}
