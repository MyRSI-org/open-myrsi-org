import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { OperationType, type HydratedOperation, type OperationTemplate, type ListMeta } from '../../../../types';
import {
    ActionButton, Banner, Field, MemberChip, MonoLabel, PageBar, Popover, Provenance, Segmented, Select, StepRail, Switch, TextInput,
} from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import LocationInput from '../../../ui/LocationInput';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useMembers } from '../../../../contexts/MembersContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNow } from '../../../../hooks/useNow';
import apiService from '../../../../services/apiService';
import { COMMS_PLAN_PROVIDERS } from '../../../../lib/commsNets';
import { listProvenance } from '../../../../lib/listMeta';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { dayClock, isPendingInvite, overlappingWindow, zoneLabel } from '../../../../lib/operations/lanes';
import type { SeatRoleWeight } from '../../../../lib/operations/splitBasis';
import ElementsEditor from '../seats/ElementsEditor';
import { useSeatCertificates, type SeatCertificateOption } from '../seats/useSeatCertificates';
import { WikiLinkTextArea, WikiLinkTextInput } from '../../wiki/editor/WikiLinkTextField';
import { typeIconOf } from '../centre/centreModel';
import { useEligiblePicks } from '../useEligiblePicks';
import { ALLIES_UNCHECKED, useJointOpsPartners } from '../useJointOpsPartners';
import EligibleStatus, { MemberPickEmpty } from '../EligibleStatus';
import SplitPicker from '../SplitPicker';
import {
    CREATE_STEPS, DURATIONS, SPLIT_OPTIONS, applyTemplate, blankNet, createPayload, createRefusal, draftChecklist,
    clearCreateStart, emptyDraft, normalizeClock, peekCreateStart, repeatAskOf, repeatLineOf, repeatOffered, repeatTimesOf, seatCountOf, splitNoteOf, templateSummary, windowOf,
    type CreateDraft, type CreateIntent, type CreateStep, type Visibility,
} from './createModel';
import RepeatFields from '../RepeatFields';
import { viewerSeriesZone } from '../../../../lib/opSeries';

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const PROVIDER_WORDS: Readonly<Record<string, string>> = Object.freeze({
    op_radio: 'Op radio', discord_voice: 'Discord voice', discord_text: 'Discord text', teamspeak: 'TeamSpeak',
    mumble: 'Mumble', simple_radio: 'SimpleRadio', dcs_srs: 'DCS-SRS', external: 'External', other: 'Other',
});

/**
 * Create an operation: template first, three steps, a view of its own (`?view=operation-new`,
 * operations:create). Everything a template fills stays editable and nothing it fills is hidden. Every
 * save is a draft first on the server; "Publish" and "Go live now" ask the same checklist the server
 * holds, and a gap is named before anything is sent.
 */
export default function CreateOperationView() {
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const timeZone = fmt.prefs.timezone ?? null;
    const { rpcAction, certifications, refreshOperations } = useData();
    const seatCertificates = useSeatCertificates();
    const { operationTemplates, operationTemplatesRead, operationTemplatesMeta, createOperation, makeSeries, operations, operationsConfig } = useOperations();
    const { setActiveView, viewOperationDetails } = useNavActions();
    const { securityClearances, members } = useMembers();
    const { discordConfig } = useConfig();
    const { addToast } = useNotification();
    const now = useNow(60_000).getTime();

    // A start picked on the centre's calendar (a day, or a time slot) arrives with the page: read once, then cleared.
    const [draft, setDraft] = useState<CreateDraft>(() => ({ ...emptyDraft(), ...(peekCreateStart() ?? {}) }));
    useEffect(() => { clearCreateStart(); }, []);
    const [step, setStep] = useState<CreateStep>('template');
    const [busy, setBusy] = useState<CreateIntent | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    // Stable: the steps' effects depend on it (the Discord channel read would otherwise restart, and drop
    // its answer, on every render while it is in flight).
    const patch = useCallback((p: Partial<CreateDraft>) => { setDraft((d) => ({ ...d, ...p })); setRefusal(null); }, []);
    const headingRef = useRef<HTMLHeadingElement>(null);

    // The allies an invite may name are the partners read's (joint operations in force both ways), never the
    // context's v15 alliances.
    const partnersRead = useJointOpsPartners(true);
    const allies = useMemo(() => (partnersRead.status === 'ready' ? partnersRead.partners.map((p) => ({ orgId: p.orgId, name: p.name })) : []), [partnersRead]);
    const myOrg = currentUser?.organizationId ?? null;

    const template = typeof draft.templateId === 'number' ? operationTemplates.find((t) => t.id === draft.templateId) ?? null : null;
    const win = windowOf(draft, timeZone);
    // The advisory names the org's own board: a joint invite it has not accepted is not a commitment yet.
    const clashes = useMemo(
        () => overlappingWindow(operations.filter((op) => !isPendingInvite(op, myOrg)), win.start ? Date.parse(win.start) : null, win.end ? Date.parse(win.end) : null),
        [operations, myOrg, win.start, win.end],
    );
    const checklist = draftChecklist(draft, 'publish', timeZone);
    const stepIndex = CREATE_STEPS.findIndex((s) => s.key === step);
    const go = (next: CreateStep) => {
        setStep(next);
        setRefusal(null);
        // The step's heading takes focus: a keyboard reader hears where they are.
        queueMicrotask(() => headingRef.current?.focus());
    };

    const save = async (intent: CreateIntent) => {
        const refused = createRefusal(draft, intent, now, timeZone);
        if (refused) {
            setRefusal(refused);
            return;
        }
        setBusy(intent);
        setRefusal(null);
        try {
            const result = await createOperation(createPayload(draft, intent, timeZone)) as (HydratedOperation & { discordEventFailed?: unknown; discordAnnouncementFailed?: unknown; announcementNotice?: unknown }) | null;
            if (result?.discordEventFailed) addToast('The Discord event was not made', null, '', { variant: 'warning', description: typeof result.discordEventFailed === 'string' ? result.discordEventFailed : undefined });
            if (result?.discordAnnouncementFailed) addToast('The Discord post was not made', null, '', { variant: 'warning', description: typeof result.discordAnnouncementFailed === 'string' ? result.discordAnnouncementFailed : undefined });
            // The channel picked is not one of Discord's: the server kept none and posted nothing, and says so in its own words.
            else if (typeof result?.announcementNotice === 'string') addToast('The Discord post was not made', null, '', { variant: 'warning', description: result.announcementNotice });
            if (result && typeof result.id === 'string') {
                // Only a press of Publish starts a series, from the operation it just published. A refusal leaves that operation published, and says so.
                const repeat = intent === 'publish' ? repeatAskOf(draft, timeZone) : null;
                if (repeat) {
                    await makeSeries(result.id, repeat).catch((e: unknown) => {
                        addToast('Published, but it will not repeat', null, '', { variant: 'warning', description: opRefusalOf(e).message });
                    });
                }
                viewOperationDetails(result);
                return;
            }
            setActiveView('operations');
        } catch (e) {
            const r = opRefusalOf(e);
            // The server makes the draft first: a refused publish leaves it, and says which.
            const draftId = (e as { body?: { operationId?: unknown } } | null)?.body?.operationId;
            if (typeof draftId === 'string') {
                addToast('Saved as a draft', null, '', { variant: 'warning', description: r.message });
                const row = await apiService.getOperation(draftId).catch(() => null) as HydratedOperation | null;
                if (row && row.id === draftId) viewOperationDetails(row);
                else setActiveView('operations');
                return;
            }
            setRefusal(r.message);
        } finally {
            setBusy(null);
        }
    };

    return (
        <div className="h-full overflow-y-auto bg-ground" data-testid="create-operation">
            {/* A record page's bar, its one h1: Operations (the way out) › New operation. */}
            <PageBar icon="fa-sitemap" crumbs={[{ label: 'Operations', onClick: () => setActiveView('operations') }, { label: 'New operation' }]} data-testid="create-bar" />
            <div className="@container mx-auto w-full max-w-[1128px] px-4 md:px-6 py-6">
                <section aria-label="New operation" className="rounded-[14px] border border-line bg-panel shadow-lift overflow-hidden motion-safe:animate-rise">
                    <header className="flex flex-wrap items-center gap-x-4 gap-y-3 px-[22px] py-[18px] border-b border-line-2">
                        <MonoLabel as="div" size="xs" tone="faint" className="min-w-0">Step {stepIndex + 1} of 3 · {CREATE_STEPS[stepIndex].label}</MonoLabel>
                        <span className="flex-1" aria-hidden="true" />
                        <StepRail
                            size="sm"
                            label="Create an operation"
                            steps={CREATE_STEPS}
                            current={step}
                            onGoTo={(k) => go(k as CreateStep)}
                            className="order-last w-full @min-[44rem]:order-none @min-[44rem]:w-[360px]"
                        />
                    </header>

                    <div className="flex flex-col @min-[60rem]:flex-row">
                        <div className="flex-1 min-w-0 px-[22px] py-6 flex flex-col gap-5">
                            <h2 ref={headingRef} tabIndex={-1} className="sr-only">{CREATE_STEPS[stepIndex].label}</h2>
                            {step !== 'template' && template && (
                                <TemplateBanner template={template} onChange={() => go('template')} />
                            )}
                            {step === 'template' && <TemplateStep draft={draft} templates={operationTemplates} meta={operationTemplatesMeta} unread={operationTemplatesRead === 'failed'} onRetry={() => { void refreshOperations(); }} onPick={(t) => setDraft((d) => applyTemplate(d, t, new Set((certifications ?? []).map((c) => c.id))))} patch={patch} />}
                            {step === 'when' && (
                                <WhenStep
                                    draft={draft}
                                    patch={patch}
                                    timeZone={timeZone}
                                    nowMs={now}
                                    clashes={clashes}
                                    clearances={securityClearances}
                                    allies={allies}
                                    alliesUnchecked={partnersRead.status === 'error'}
                                    members={members.filter((m) => m.id !== currentUser?.id)}
                                    me={currentUser ? { id: currentUser.id, name: currentUser.name, avatarUrl: currentUser.avatarUrl } : null}
                                    discordOn={!!discordConfig?.clientId}
                                    defaultChannelId={discordConfig?.defaultOperationAnnounceChannelId}
                                    rpc={rpcAction}
                                />
                            )}
                            {step === 'need' && <NeedStep draft={draft} patch={patch} seatRoles={operationsConfig?.seatRoles ?? null} certificates={seatCertificates} />}

                            {refusal && (
                                <p key={refusal} role="alert" className="flex items-start gap-2 text-[12.5px] text-risk motion-safe:transition-[opacity,translate] motion-safe:duration-200 motion-safe:starting:opacity-0 motion-safe:starting:-translate-y-1" data-testid="create-refusal">
                                    <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                                    <span>{refusal}</span>
                                </p>
                            )}

                            <footer className="pt-5 border-t border-line-2 flex flex-wrap items-center gap-2.5">
                                {stepIndex > 0 && (
                                    <ActionButton variant="link" size="sm" icon={<i className="fa-solid fa-arrow-left" />} onClick={() => go(CREATE_STEPS[stepIndex - 1].key)}>Back</ActionButton>
                                )}
                                <span className="flex-1" aria-hidden="true" />
                                <ActionButton variant="ghost" size="sm" loading={busy === 'draft'} disabled={busy !== null && busy !== 'draft'} onClick={() => { void save('draft'); }}>
                                    Save as draft
                                </ActionButton>
                                {step !== 'need' ? (
                                    <ActionButton size="sm" trailing={<i className="fa-solid fa-arrow-right" />} onClick={() => go(CREATE_STEPS[stepIndex + 1].key)}>
                                        Next · {CREATE_STEPS[stepIndex + 1].label.toLowerCase()}
                                    </ActionButton>
                                ) : (
                                    <ActionButton size="sm" loading={busy === 'publish'} disabled={busy !== null && busy !== 'publish'} onClick={() => { void save('publish'); }}>
                                        Publish
                                    </ActionButton>
                                )}
                            </footer>
                        </div>

                        <aside className="@min-[60rem]:w-[330px] shrink-0 border-t border-line-2 @min-[60rem]:border-t-0 @min-[60rem]:border-l px-[22px] py-6 flex flex-col gap-5" aria-label="Before it publishes">
                            <section>
                                <MonoLabel as="h3" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">What members will see</MonoLabel>
                                <Preview draft={draft} timeZone={timeZone} />
                                <p className="mt-3 text-[12px] leading-relaxed text-dim">One row in the lanes, and the Discord post you choose. Members claim a seat from it.</p>
                            </section>
                            <section className="pt-5 border-t border-line-2" data-testid="create-checklist">
                                <MonoLabel as="h3" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Before it can publish</MonoLabel>
                                <ul className="mt-3.5 flex flex-col gap-2.5">
                                    {checklist.map((item) => (
                                        <li key={item.key} className="flex items-center gap-2.5 text-[12.5px]" data-done={item.done ? '' : undefined}>
                                            <i
                                                className={cx('fa-solid w-3.5 text-center text-[11px]', item.done ? 'fa-check text-ok' : item.blocking ? 'fa-xmark text-risk' : 'fa-minus text-faint')}
                                                aria-hidden="true"
                                            />
                                            <span className={cx('flex-1', item.done ? 'text-ink-2' : item.blocking ? 'text-ink font-semibold' : 'text-dim')}>{item.label}</span>
                                            {!item.done && (
                                                <MonoLabel size="xs" tone={item.blocking ? 'risk' : 'faint'}>{item.blocking ? 'Missing' : 'Optional'}</MonoLabel>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            </section>
                            <section className="mt-auto rounded-[11px] border border-accent-line bg-accent-soft/40 px-4 py-3.5" data-testid="create-go-live">
                                <MonoLabel as="h3" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">
                                    <i className="fa-solid fa-bolt mr-1.5" aria-hidden="true" />Go live now instead
                                </MonoLabel>
                                <p className="mt-2.5 text-[12px] leading-relaxed text-mute">Skip the schedule and open the operation now, for when someone says &ldquo;we&apos;re doing this, who&apos;s coming&rdquo;.</p>
                                <ActionButton variant="ghost" size="sm" className="mt-3" loading={busy === 'goLive'} disabled={busy !== null && busy !== 'goLive'} onClick={() => { void save('goLive'); }}>
                                    Go live now
                                </ActionButton>
                            </section>
                        </aside>
                    </div>
                </section>
            </div>
        </div>
    );
}

// ── Step 1 · Template ────────────────────────────────────────────────────────────────────────────

function TemplateStep({ draft, templates, meta, unread, onRetry, onPick, patch }: {
    draft: CreateDraft;
    templates: OperationTemplate[];
    /** The templates' window; a cut one says the first N by name are all that is offered. */
    meta?: ListMeta | null;
    /** The templates could not be read: From scratch is not all there is. */
    unread: boolean;
    onRetry: () => void;
    onPick: (t: OperationTemplate | null) => void;
    patch: (p: Partial<CreateDraft>) => void;
}) {
    const sorted = useMemo(() => [...templates].sort((a, b) => a.name.localeCompare(b.name)), [templates]);
    const provenance = listProvenance(meta, { what: 'templates', remedy: '' });
    const card = (selected: boolean) => cx(
        'text-left rounded-[12px] border px-[17px] py-4 transition-colors',
        selected ? 'border-accent-line bg-accent-soft/50' : 'border-line bg-panel-2 hover:border-line-strong',
        FOCUS,
    );
    return (
        <>
            <section aria-labelledby="start-from" className="flex flex-col gap-3">
                <MonoLabel as="h3" id="start-from" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Start from</MonoLabel>
                <div className="grid gap-3 grid-cols-1 @min-[36rem]:grid-cols-2" data-testid="template-cards">
                    {sorted.map((t) => (
                        <button key={t.id} type="button" aria-pressed={draft.templateId === t.id} onClick={() => onPick(t)} className={card(draft.templateId === t.id)}>
                            <span className="flex items-center gap-2.5 text-[14px] font-semibold text-ink">
                                <i className="fa-solid fa-clipboard-list text-[13px] text-accent" aria-hidden="true" />{t.name}
                            </span>
                            <span className="block mt-2.5 text-[12px] text-mute">{templateSummary(t)}</span>
                        </button>
                    ))}
                    <button type="button" aria-pressed={draft.templateId === null} onClick={() => onPick(null)} className={card(draft.templateId === null)}>
                        <span className="flex items-center gap-2.5 text-[14px] font-semibold text-ink">
                            <i className="fa-solid fa-file text-[13px] text-accent" aria-hidden="true" />From scratch
                        </span>
                        <span className="block mt-2.5 text-[12px] text-mute">Nothing pre-filled.</span>
                    </button>
                </div>
                {provenance && <Provenance {...provenance} />}
                {unread && (
                    <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-mute" data-testid="template-unread">
                        <span>Couldn&apos;t read the templates.</span>
                        <ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>
                    </p>
                )}
            </section>
            <section aria-labelledby="what-it-is" className="flex flex-col gap-4">
                <MonoLabel as="h3" id="what-it-is" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">What it is</MonoLabel>
                <div className="grid gap-4 grid-cols-1 @min-[36rem]:grid-cols-[minmax(0,1fr)_200px]">
                    <Field label="Name" required>
                        <TextInput value={draft.name} onChange={(e) => patch({ name: e.target.value })} maxLength={120} autoComplete="off" placeholder="OP LANTERN · Night SAR sweep" />
                    </Field>
                    <Field label="Type">
                        <Select value={draft.type} onChange={(e) => patch({ type: e.target.value as OperationType })}>
                            {Object.values(OperationType).map((t) => <option key={t} value={t}>{t}</option>)}
                        </Select>
                    </Field>
                </div>
                <Field label="Mission line" hint="S2. The one sentence members read first.">
                    <WikiLinkTextInput value={draft.mission} onValueChange={(mission) => patch({ mission })} maxLength={4000} autoComplete="off" />
                </Field>
                <Field label="Situation" hint="S1. Optional. What members walk into.">
                    <WikiLinkTextArea value={draft.situation} onValueChange={(situation) => patch({ situation })} maxLength={OPERATION_TEXT_LIMITS.situation} rows={3} />
                </Field>
                <Field label="Rules of engagement" hint="Optional.">
                    <WikiLinkTextArea value={draft.roe} onValueChange={(roe) => patch({ roe })} maxLength={4000} rows={2} />
                </Field>
            </section>
        </>
    );
}

function TemplateBanner({ template, onChange }: { template: OperationTemplate; onChange: () => void }) {
    return (
        <Banner tone="ok" variant="boxed" data-testid="template-banner" role={undefined} icon={<i className="fa-solid fa-clipboard-list" />}
            title={`From template · ${template.name}`}
            action={<ActionButton variant="link" size="sm" onClick={onChange}>Change</ActionButton>}>
            {templateSummary(template)} came with it. All of it stays editable.
        </Banner>
    );
}

// ── Step 2 · When and where ──────────────────────────────────────────────────────────────────────

interface WhenStepProps {
    draft: CreateDraft;
    patch: (p: Partial<CreateDraft>) => void;
    timeZone: string | null;
    nowMs: number;
    clashes: HydratedOperation[];
    clearances: Array<{ id: number; level: number; name: string }>;
    allies: Array<{ orgId: string; name: string }>;
    /** The partners read failed: said in words, never "no allies". */
    alliesUnchecked: boolean;
    members: Array<{ id: number; name: string; avatarUrl?: string }>;
    me: { id: number; name: string; avatarUrl?: string } | null;
    discordOn: boolean;
    defaultChannelId?: string;
    rpc: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
}

function WhenStep({ draft, patch, timeZone, nowMs, clashes, clearances, allies, alliesUnchecked, members, me, discordOn, defaultChannelId, rpc }: WhenStepProps) {
    const zone = zoneLabel(timeZone, nowMs);
    const visibility = draft.visibility;
    return (
        <>
            <section aria-labelledby="when" className="flex flex-col gap-3">
                <MonoLabel as="h3" id="when" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">When · times in {zone}</MonoLabel>
                <div className="grid gap-3 grid-cols-2 @min-[36rem]:grid-cols-[minmax(0,1fr)_130px_160px]">
                    <Field label="Starts" className="col-span-2 @min-[36rem]:col-span-1">
                        <TextInput type="date" value={draft.date} onChange={(e) => patch({ date: e.target.value })} />
                    </Field>
                    <Field label="At">
                        {/* 24-hour, as every time in Operations is (a native time input follows the browser's 12/24-hour habit). */}
                        <TextInput
                            value={draft.time}
                            onChange={(e) => patch({ time: e.target.value })}
                            onBlur={(e) => patch({ time: normalizeClock(e.target.value) })}
                            inputMode="numeric"
                            placeholder="20:00"
                            maxLength={5}
                            autoComplete="off"
                            className="font-mono"
                        />
                    </Field>
                    <Field label="Runs for">
                        <Select value={String(draft.durationMins)} onChange={(e) => patch({ durationMins: Number(e.target.value) })}>
                            {DURATIONS.map((d) => <option key={d.mins} value={d.mins}>{d.label}</option>)}
                        </Select>
                    </Field>
                </div>
                {/* hidden, never greyed, when a code or an ally rule a series out. */}
                {repeatOffered(draft) && (
                    <div className="grid gap-3 grid-cols-2 @min-[36rem]:grid-cols-[minmax(0,1fr)_130px_160px]" data-testid="create-repeats">
                        <RepeatFields
                            every={draft.repeatEvery}
                            times={draft.repeatTimes}
                            onEvery={(repeatEvery) => patch({ repeatEvery })}
                            onTimes={(repeatTimes) => patch({ repeatTimes })}
                            hint="Starts when you publish."
                        />
                    </div>
                )}
                {clashes.length > 0 && (
                    <Banner tone="warn" variant="boxed" role="status" data-testid="create-overlap" icon={<i className="fa-solid fa-triangle-exclamation" />}
                        title={<>{clashes.slice(0, 2).map((op) => op.name).join(' and ')} {clashes.length === 1 ? 'overlaps' : 'overlap'} this window.{clashes.length > 2 ? ` ${clashes.length - 2} more too.` : ''}</>} />
                )}
            </section>
            <Field label="Where">
                <LocationInput value={draft.locationText} onChange={(v) => patch({ locationText: v })} required={false} placeholder="Search a place" />
            </Field>
            <section aria-labelledby="who-for" className="flex flex-col gap-3">
                <MonoLabel as="h3" id="who-for" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Who can see it</MonoLabel>
                <Segmented
                    label="Who can see it"
                    value={visibility}
                    onChange={(v) => patch({ visibility: v as Visibility })}
                    options={[
                        { value: 'everyone', label: 'Everyone' },
                        { value: 'clearance', label: 'By clearance' },
                        { value: 'code', label: 'Code required' },
                    ]}
                    className="self-start max-w-full"
                />
                {visibility === 'clearance' && (
                    <Field label="Cleared to" className="max-w-xs">
                        <Select value={String(draft.clearanceLevel)} onChange={(e) => patch({ clearanceLevel: Number(e.target.value) })}>
                            {clearances.filter((c) => c.level > 0).map((c) => <option key={c.id} value={c.level}>Level {c.level} · {c.name}</option>)}
                        </Select>
                    </Field>
                )}
                {visibility === 'code' && (
                    <Field label="Code" hint="Members off the roster see when it runs and nothing else until they enter it." className="max-w-xs">
                        <TextInput data-capture="secret" value={draft.joinCode} onChange={(e) => patch({ joinCode: e.target.value })} maxLength={64} autoComplete="off" className="font-mono tracking-[0.2em]" />
                    </Field>
                )}
                {allies.length > 0 && (
                    <AllyPicker allies={allies} picked={draft.allies} onChange={(next) => patch({ allies: next })} />
                )}
                {alliesUnchecked && <p className="text-[12.5px] text-mute" data-testid="create-allies-unchecked">{ALLIES_UNCHECKED}</p>}
            </section>
            <section aria-labelledby="who-runs" className="flex flex-col gap-2.5">
                <div className="flex items-center gap-3">
                    <MonoLabel as="h3" id="who-runs" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Who runs it</MonoLabel>
                    <span className="flex-1" aria-hidden="true" />
                    {draft.deputies.length < OPERATION_TEXT_LIMITS.runDeputies && (
                        <DeputyPicker members={members} picked={draft.deputies} rpc={rpc} onPick={(id) => patch({ deputies: [...draft.deputies, id] })} />
                    )}
                </div>
                {me && (
                    <div className="flex items-center gap-3 rounded-[11px] border border-accent-line bg-panel-2 px-4 py-3">
                        <MemberChip userId={me.id} person={me} density="row" meta="Commander · you" link="none" />
                        <span className="flex-1" aria-hidden="true" />
                        <MonoLabel size="xs" tone="faint">Full control</MonoLabel>
                    </div>
                )}
                {draft.deputies.map((id) => {
                    const m = members.find((x) => x.id === id);
                    return (
                        <div key={id} className="flex items-center gap-3 rounded-[11px] border border-line bg-panel-2 px-4 py-3" data-testid="deputy-row">
                            <MemberChip userId={id} person={m ? { id, name: m.name, avatarUrl: m.avatarUrl } : { id, name: 'A member' }} density="row" meta="Deputy" link="none" />
                            <span className="flex-1" aria-hidden="true" />
                            <span className="font-mono text-[9px] font-bold uppercase tracking-[0.1em] text-ok border border-ok/30 bg-ok/8 rounded-[5px] px-2 py-[6px]">Run</span>
                            <button type="button" onClick={() => patch({ deputies: draft.deputies.filter((d) => d !== id) })} aria-label={`Remove ${m?.name ?? 'this deputy'}`} className={cx('size-8 rounded-lg text-dim hover:text-risk hover:bg-ghost', FOCUS)}>
                                <i className="fa-solid fa-xmark" aria-hidden="true" />
                            </button>
                        </div>
                    );
                })}
                <p className="text-[12px] leading-relaxed text-dim">A deputy can go live and close the operation, and seat people while it runs.</p>
            </section>
            {discordOn && <DiscordOptions draft={draft} patch={patch} defaultChannelId={defaultChannelId} rpc={rpc} />}
        </>
    );
}

function AllyPicker({ allies, picked, onChange }: { allies: Array<{ orgId: string; name: string }>; picked: string[]; onChange: (next: string[]) => void }) {
    return (
        <fieldset className="flex flex-col gap-2">
            <legend className="font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint mb-1">Allied orgs invited</legend>
            <div className="flex flex-wrap gap-2">
                {allies.map((a) => {
                    const on = picked.includes(a.orgId);
                    return (
                        <button
                            key={a.orgId}
                            type="button"
                            aria-pressed={on}
                            onClick={() => onChange(on ? picked.filter((x) => x !== a.orgId) : [...picked, a.orgId])}
                            className={cx('inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[12px] font-semibold transition-colors', on ? 'border-info/40 bg-info/10 text-info' : 'border-line text-mute hover:text-ink', FOCUS)}
                        >
                            <i className={cx('fa-solid', on ? 'fa-check' : 'fa-handshake', 'text-[10px]')} aria-hidden="true" />{a.name}
                        </button>
                    );
                })}
            </div>
        </fieldset>
    );
}

/**
 * Who may be named a deputy before there is an operation is the SERVER's answer (operation:get_eligible_deputies:
 * the org's members who can open operations — never a Client — less the caller), asked as the picker opens. Whether a
 * pick can open THIS operation (its clearance and markers) is the create's own check, refused in words.
 */
function DeputyPicker({ members, picked, rpc, onPick }: { members: Array<{ id: number; name: string; avatarUrl?: string }>; picked: number[]; rpc: WhenStepProps['rpc']; onPick: (id: number) => void }) {
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState('');
    const { rosterState } = useMembers();
    const eligible = useEligiblePicks(rpc, 'operation:get_eligible_deputies', null, 'deputy');
    const allowed = eligible.view.state === 'ready' ? eligible.view.ids : null;
    const term = q.trim().toLowerCase();
    const list = allowed === null ? [] : members.filter((m) => allowed.has(m.id) && !picked.includes(m.id) && (!term || m.name.toLowerCase().includes(term))).slice(0, 8);
    return (
        <Popover
            open={open}
            onOpenChange={(next) => { setOpen(next); if (next) eligible.ask(); }}
            label="Add a deputy"
            role="dialog"
            placement="bottom-end"
            className="w-64"
            trigger={(t) => (
                <button {...t} type="button" className={cx('font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-accent hover:text-accent-hover rounded-sm', FOCUS)}>
                    + Deputy
                </button>
            )}
        >
            <div className="flex flex-col gap-2 p-1">
                <TextInput type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a member" aria-label="Find a member" autoComplete="off" className="py-2" />
                <ul className="max-h-56 overflow-y-auto flex flex-col">
                    <EligibleStatus view={eligible.view} onRetry={eligible.ask} checking="Checking who can be a deputy" failed="Couldn't check who can be a deputy." />
                    {allowed !== null && list.length === 0 && <MemberPickEmpty rosterState={rosterState} members={members.length} none={term ? 'Nobody matches.' : 'Nobody else can be a deputy.'} />}
                    {list.map((m) => (
                        <li key={m.id}>
                            <button type="button" onClick={() => { setOpen(false); setQ(''); onPick(m.id); }} className={cx('w-full flex items-center rounded-md px-2 py-1.5 text-left hover:bg-panel-2', FOCUS)}>
                                <MemberChip userId={m.id} person={m} density="inline" link="none" />
                            </button>
                        </li>
                    ))}
                </ul>
            </div>
        </Popover>
    );
}

function DiscordOptions({ draft, patch, defaultChannelId, rpc }: { draft: CreateDraft; patch: (p: Partial<CreateDraft>) => void; defaultChannelId?: string; rpc: WhenStepProps['rpc'] }) {
    const [channels, setChannels] = useState<Array<{ id: string; name: string; type: number }> | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        if (!draft.discordAnnounce || channels !== null) return;
        let alive = true;
        rpc('discord:list_guild_channels', { forceRefresh: false })
            .then((r) => {
                if (!alive) return;
                const list = ((r as { channels?: Array<{ id: string; name: string; type: number }> } | null)?.channels ?? []).filter((c) => c.type === 0 || c.type === 5);
                setChannels(list);
                if (!draft.discordChannelId && defaultChannelId) patch({ discordChannelId: defaultChannelId });
            })
            .catch((e: unknown) => { if (alive) { setChannels([]); setError(opRefusalOf(e).message); } });
        return () => { alive = false; };
    }, [draft.discordAnnounce, channels, rpc, defaultChannelId, draft.discordChannelId, patch]);
    return (
        <section aria-labelledby="tell-discord" className="flex flex-col gap-3">
            <MonoLabel as="h3" id="tell-discord" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Tell Discord</MonoLabel>
            <Switch label="Make a Discord event" hint="Posted when you publish, with the start and end above." checked={draft.discordEvent} onChange={(v) => patch({ discordEvent: v })} />
            <Switch label="Post an announcement" hint="An embed in a channel you pick, posted when you publish." checked={draft.discordAnnounce} onChange={(v) => patch({ discordAnnounce: v })} />
            {draft.discordAnnounce && (
                <Field label="Channel" error={error} className="max-w-sm">
                    <Select value={draft.discordChannelId} onChange={(e) => patch({ discordChannelId: e.target.value })} disabled={channels === null}>
                        <option value="">{channels === null ? 'Loading channels…' : 'Pick a channel'}</option>
                        {(channels ?? []).map((c) => <option key={c.id} value={c.id}>{c.type === 5 ? 'Announcements · ' : '#'}{c.name}</option>)}
                    </Select>
                </Field>
            )}
            <Switch label="Starting-soon notice" hint="A post about 15 minutes before it starts." checked={draft.discordStartNotice} onChange={(v) => patch({ discordStartNotice: v })} />
        </section>
    );
}

// ── Step 3 · What you need ───────────────────────────────────────────────────────────────────────

function NeedStep({ draft, patch, seatRoles, certificates }: { draft: CreateDraft; patch: (p: Partial<CreateDraft>) => void; seatRoles: readonly SeatRoleWeight[] | null; certificates: readonly SeatCertificateOption[] | null }) {
    return (
        <>
            <ElementsEditor elements={draft.elements} onChange={(elements) => patch({ elements })} seatRoles={seatRoles} certificates={certificates} />
            <section aria-labelledby="comms" className="flex flex-col gap-3">
                <div className="flex items-center gap-3">
                    <MonoLabel as="h3" id="comms" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Comms</MonoLabel>
                    <MonoLabel size="xs" tone="faint">The first net is the one members see while it runs</MonoLabel>
                </div>
                {draft.nets.map((net, i) => (
                    <div key={net.key} className="grid gap-2 grid-cols-[minmax(0,1fr)_auto] @min-[36rem]:grid-cols-[minmax(0,1fr)_170px_minmax(0,1fr)_auto] items-end" data-testid="net-draft">
                        <Field label={i === 0 ? 'Net' : `Net ${i + 1}`}>
                            <TextInput value={net.label} onChange={(e) => patch({ nets: draft.nets.map((n) => (n.key === net.key ? { ...n, label: e.target.value } : n)) })} maxLength={120} placeholder="MED-NET" autoComplete="off" />
                        </Field>
                        <Field label="Carrier" className="order-3 @min-[36rem]:order-none">
                            <Select value={net.provider} onChange={(e) => patch({ nets: draft.nets.map((n) => (n.key === net.key ? { ...n, provider: e.target.value as typeof n.provider } : n)) })}>
                                {COMMS_PLAN_PROVIDERS.map((p) => <option key={p} value={p}>{PROVIDER_WORDS[p] ?? p}</option>)}
                            </Select>
                        </Field>
                        <Field label="Channel or frequency" className="order-4 @min-[36rem]:order-none col-span-2 @min-[36rem]:col-span-1">
                            <TextInput value={net.channel} onChange={(e) => patch({ nets: draft.nets.map((n) => (n.key === net.key ? { ...n, channel: e.target.value } : n)) })} maxLength={120} autoComplete="off" />
                        </Field>
                        <button
                            type="button"
                            onClick={() => patch({ nets: draft.nets.filter((n) => n.key !== net.key) })}
                            aria-label={`Remove ${net.label || `net ${i + 1}`}`}
                            className={cx('order-2 @min-[36rem]:order-none size-10 rounded-lg text-dim hover:text-risk hover:bg-ghost', FOCUS)}
                        >
                            <i className="fa-solid fa-xmark" aria-hidden="true" />
                        </button>
                    </div>
                ))}
                <ActionButton variant="link" size="sm" className="self-start" icon={<i className="fa-solid fa-plus" />} onClick={() => patch({ nets: [...draft.nets, blankNet()] })}>
                    {draft.nets.length ? 'Add another net' : 'Add a net'}
                </ActionButton>
            </section>
            <section aria-labelledby="split" className="flex flex-col gap-3">
                <MonoLabel as="h3" id="split" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">The split</MonoLabel>
                <SplitPicker
                    label="How the take is split"
                    value={draft.split}
                    onChange={(v) => patch({ split: v })}
                    options={SPLIT_OPTIONS}
                    className="self-start"
                />
                <p className="text-[12px] leading-relaxed text-dim" data-testid="create-split-note">{splitNoteOf(draft.split)}</p>
                <Switch label="Track the take" hint="Record what the operation earns and spends." checked={draft.tracksUec} onChange={(v) => patch({ tracksUec: v })} />
            </section>
        </>
    );
}

// ── The rail's preview ───────────────────────────────────────────────────────────────────────────

/** "What members will see" (1i): the lane row this operation becomes, as drawn. */
function Preview({ draft, timeZone }: { draft: CreateDraft; timeZone: string | null }) {
    const { start, end } = windowOf(draft, timeZone);
    const seats = seatCountOf(draft.elements);
    const repeat = draft.repeatEvery !== 0 && repeatOffered(draft)
        ? repeatLineOf({ startIso: start, endIso: end, timeZone: viewerSeriesZone(timeZone), everyWeeks: draft.repeatEvery, occurrences: repeatTimesOf(draft.repeatTimes) })
        : null;
    const meta = [
        start ? dayClock(Date.parse(start), timeZone) : 'No date yet',
        String(draft.type).toUpperCase(),
        seats ? `${seats} seat${seats === 1 ? '' : 's'}` : null,
    ].filter(Boolean).join(' · ');
    return (
        <div className="mt-3.5 flex items-center gap-3 rounded-[11px] border border-line bg-panel-2 px-4 py-3" data-testid="create-preview">
            <i className={cx('fa-solid', typeIconOf(draft.type), 'text-[13px] text-mute w-4 text-center')} aria-hidden="true" />
            <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold leading-tight text-ink truncate">
                    {draft.visibility === 'code' ? 'Classified · code required' : draft.name.trim() || 'A new operation'}
                </div>
                <div className="mt-1.5 font-mono text-[9.5px] leading-none text-faint uppercase truncate">{meta}</div>
                {repeat && <div className="mt-1.5 font-mono text-[9.5px] leading-snug text-faint uppercase" data-testid="create-preview-repeat">{repeat}</div>}
            </div>
            <span className="shrink-0 font-mono text-[9px] font-bold uppercase tracking-[0.1em] rounded-[5px] px-2 py-[7px] bg-accent text-on-accent">
                {draft.visibility === 'code' ? 'Enter the code' : 'Claim a seat'}
            </span>
        </div>
    );
}
