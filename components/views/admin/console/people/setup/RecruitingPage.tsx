import React, { useCallback, useState } from 'react';
import { useData } from '../../../../../../contexts/DataContext';
import { useNotification } from '../../../../../../contexts/NotificationContext';
import {
    OPENINGS_MODELS, PIPELINE_PRESETS, PIPELINE_STAGES, SPONSORSHIP_MODES, STAGE_NAME_MAX,
    type OpeningsModel, type PipelinePreset, type SponsorshipMode, type StageType,
} from '../../../../../../lib/peopleOps';
import { ActionButton, ChoiceCard, Field, MonoLabel, Select, TextInput } from '../../../../../shared/ui';
import ConsolePage from '../../shell/ConsolePage';
import type { ConsolePageRenderProps } from '../../registry/types';
import { SaveRow } from '../../publicFace/SectionParts';
import {
    COOLDOWN_BOUNDS, MIDDLE_TYPES, OPENINGS_WORDS, PIPELINE_PROBLEM_WORDS, PRESET_WORDS, SPONSORSHIP_WORDS, STAGE_TYPE_SENTENCE, STAGE_TYPE_WORDS,
    STALE_PIPELINE_WORDS, STALE_SETTINGS_WORDS, daysOf, draftOfStages, dropStage, isLockedAt, moveStage, presetOf, sameStages, setupCode,
    setupWords, stagesPayload, type PeopleSetup, type StageDraft,
} from './setupModel';
import { MoveButtons, ReorderHint, SetupBody, SetupSection } from './SetupParts';
import { ROW_CLASS, usePeopleSetup, useReorder } from './setupHooks';

/**
 * Admin Console › People › Recruiting: how someone becomes a member. The presets as ChoiceCards, the org's own
 * stages reorderable by drag, the move buttons and the reader's keys, then sponsorship, the decline cool-down and
 * the openings model.
 *
 * Two writers, each a compare-and-set on its own version: the stages through `hr:set_pipeline` (`pipeline_version`;
 * 409 STALE_PIPELINE, a stage holding open applications STAGE_IN_USE) and the rest through `hr:update_settings`
 * (`hr_settings.version`; 409 STALE_SETTINGS), sending only the fields changed. A stale answer drops the draft, reads
 * again and says so; any other refusal is said in the server's words with the draft kept.
 */
export default function RecruitingPage({ page }: ConsolePageRenderProps) {
    const setup = usePeopleSetup();
    return (
        <ConsolePage page={page} width="narrow" explainer="How someone becomes a member: the stages, who may sponsor them, and when a declined applicant may apply again.">
            <SetupBody setup={setup}>{(data) => <Recruiting data={data} reload={setup.retry} />}</SetupBody>
        </ConsolePage>
    );
}

let newStageSeq = 0;

function Recruiting({ data, reload }: { data: PeopleSetup; reload: () => Promise<void> }) {
    const { rpcAction } = useData();
    const { confirm } = useNotification();

    // ── The stages ──
    const [stagesDraft, setStagesDraft] = useState<StageDraft[] | null>(null);
    const stages = stagesDraft ?? draftOfStages(data.stages);
    const stagesChanged = stagesDraft !== null && !sameStages(stagesDraft, data.stages);
    const [stagesSaving, setStagesSaving] = useState(false);
    const [stagesSaved, setStagesSaved] = useState(false);
    const [stagesFailed, setStagesFailed] = useState<string | null>(null);
    const preset = presetOf(data.stages);

    const edit = (next: StageDraft[]) => { setStagesDraft(next); setStagesSaved(false); };
    const editStage = (key: string, patch: Partial<StageDraft>) => edit(stages.map((s) => (s.key === key ? { ...s, ...patch } : s)));
    const move = useCallback((key: string, step: -1 | 1) => {
        setStagesDraft((prev) => {
            const list = prev ?? draftOfStages(data.stages);
            return moveStage(list, list.findIndex((s) => s.key === key), step) ?? list;
        });
        setStagesSaved(false);
    }, [data.stages]);
    const drop = useCallback((from: string, to: string) => {
        setStagesDraft((prev) => {
            const list = prev ?? draftOfStages(data.stages);
            return dropStage(list, from, to) ?? list;
        });
        setStagesSaved(false);
    }, [data.stages]);
    const keyOf = useCallback((s: StageDraft) => s.key, []);
    const { rowProps } = useReorder(keyOf, move, drop);

    const addStage = () => {
        const taken = new Set(stages.map((s) => s.name.trim().toLowerCase()));
        let n = stages.length;
        while (taken.has(`stage ${n}`)) n += 1;
        newStageSeq += 1;
        const fresh: StageDraft = { key: `new-${newStageSeq}`, id: null, name: `Stage ${n}`, stageType: 'conversation', dueText: '' };
        edit([...stages.slice(0, -1), fresh, stages[stages.length - 1]]);
    };

    const pipelineFailed = async (err: unknown) => {
        if (setupCode(err) === 'STALE_PIPELINE') {
            setStagesDraft(null);
            await reload();
            setStagesFailed(STALE_PIPELINE_WORDS);
        } else {
            setStagesFailed(setupWords(err, 'The stages did not save. Try again.'));
        }
    };
    const saveStages = async () => {
        const payload = stagesPayload(stages);
        if ('problem' in payload) { setStagesFailed(PIPELINE_PROBLEM_WORDS[payload.problem]); return; }
        setStagesSaving(true);
        setStagesFailed(null);
        try {
            await rpcAction('hr:set_pipeline', { stages: payload.stages, baseVersion: data.settings.pipelineVersion });
            setStagesDraft(null);
            await reload();
            setStagesSaved(true);
        } catch (err) {
            await pipelineFailed(err);
        } finally {
            setStagesSaving(false);
        }
    };
    const choosePreset = async (k: PipelinePreset) => {
        if (k === preset) return;
        const words = PRESET_WORDS[k];
        const ok = await confirm({
            title: `Use ${words.title}?`,
            message: `Its ${PIPELINE_PRESETS[k].length} stages replace yours. The first and last keep their place and take its names. A stage with open applications on it stays until they move.`,
            confirmText: `Use ${words.title}`,
        });
        if (!ok) return;
        setStagesSaving(true);
        setStagesFailed(null);
        try {
            await rpcAction('hr:set_pipeline', { preset: k, baseVersion: data.settings.pipelineVersion });
            setStagesDraft(null);
            await reload();
            setStagesSaved(true);
        } catch (err) {
            await pipelineFailed(err);
        } finally {
            setStagesSaving(false);
        }
    };

    // ── Sponsorship, the cool-down, the openings model ──
    const [spon, setSpon] = useState<SponsorshipMode | null>(null);
    const [cooldownText, setCooldownText] = useState<string | null>(null);
    const [openings, setOpenings] = useState<OpeningsModel | null>(null);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const s = data.settings;
    const sponsorship = spon ?? s.sponsorshipMode;
    const cooldownShown = cooldownText ?? String(s.declineCooldownDays);
    const cooldown = daysOf(cooldownShown, COOLDOWN_BOUNDS);
    const openingsModel = openings ?? s.openingsModel;
    const changed: Record<string, unknown> = {};
    if (sponsorship !== s.sponsorshipMode) changed.sponsorshipMode = sponsorship;
    if (cooldown !== undefined && cooldown !== s.declineCooldownDays) changed.declineCooldownDays = cooldown;
    if (openingsModel !== s.openingsModel) changed.openingsModel = openingsModel;
    const count = Object.keys(changed).length + (cooldown === undefined ? 1 : 0);
    const discard = () => { setSpon(null); setCooldownText(null); setOpenings(null); setFailed(null); };
    const save = async () => {
        setSaving(true);
        setFailed(null);
        try {
            await rpcAction('hr:update_settings', { baseVersion: s.version, ...changed });
            discard();
            await reload();
            setSaved(true);
        } catch (err) {
            if (setupCode(err) === 'STALE_SETTINGS') {
                discard();
                await reload();
                setFailed(STALE_SETTINGS_WORDS);
            } else {
                setFailed(setupWords(err, 'Nothing changed. Try again in a moment.'));
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="flex flex-col gap-5" data-testid="console-recruiting">
            <ChoiceCard<PipelinePreset>
                name="recruiting-preset"
                legend="Start from a preset"
                options={(Object.keys(PIPELINE_PRESETS) as PipelinePreset[]).map((k) => ({
                    value: k, title: PRESET_WORDS[k].title, sentence: PRESET_WORDS[k].size, badge: `${PIPELINE_PRESETS[k].length} stages`,
                }))}
                value={preset}
                onChange={(k) => { void choosePreset(k); }}
                columns={3}
            />

            <SetupSection title="Your stages" meta={`${stages.length} stages${preset ? ` · ${PRESET_WORDS[preset].title}` : ''}`} testId="recruiting-stages">
                <ol className="flex flex-col gap-2" aria-label="Your stages">
                    {stages.map((st, i) => {
                        const locked = isLockedAt(i, stages.length);
                        const props = rowProps(st, !locked);
                        const label = st.name.trim() || `Stage ${i + 1}`;
                        return (
                            <li key={st.key} {...props} aria-label={`${String(i + 1).padStart(2, '0')} ${label}`} className={ROW_CLASS(!!props['data-dragging'])} data-stage={st.name}>
                                <span className="flex w-10 items-center gap-1.5 font-mono text-[12px] tabular-nums text-faint">
                                    {!locked && <i className="fa-solid fa-grip-vertical cursor-grab text-[10px]" aria-hidden="true" />}
                                    {String(i + 1).padStart(2, '0')}
                                </span>
                                <span className="min-w-[10rem] flex-1">
                                    <TextInput aria-label={`Stage ${i + 1} name`} value={st.name} maxLength={STAGE_NAME_MAX} onChange={(e) => editStage(st.key, { name: e.target.value })} />
                                </span>
                                <span className="min-w-[9rem]">
                                    {locked ? (
                                        <MonoLabel size="xs" tone="accent" className="inline-flex items-center gap-1.5" title={STAGE_TYPE_SENTENCE[st.stageType]}>
                                            <i className="fa-solid fa-lock text-[9px]" aria-hidden="true" />
                                            {STAGE_TYPE_WORDS[st.stageType]}
                                        </MonoLabel>
                                    ) : (
                                        <Select aria-label={`What ${label} does`} value={st.stageType} onChange={(e) => editStage(st.key, { stageType: e.target.value as StageType })}>
                                            {MIDDLE_TYPES.map((t) => <option key={t} value={t}>{STAGE_TYPE_WORDS[t]}</option>)}
                                        </Select>
                                    )}
                                </span>
                                <span className="flex w-[8.5rem] items-center gap-2">
                                    <TextInput aria-label={`${label}: typically, in days`} inputMode="numeric" placeholder="Days" maxLength={3} value={st.dueText} onChange={(e) => editStage(st.key, { dueText: e.target.value })} className="tabular-nums" />
                                    <span className="text-[12px] text-faint">days</span>
                                </span>
                                {!locked && (
                                    <span className="ml-auto flex items-center">
                                        <MoveButtons name={label} canUp={i > 1} canDown={i < stages.length - 2} onMove={(step) => move(st.key, step)} />
                                        <button
                                            type="button"
                                            aria-label={`Remove ${label}`}
                                            onClick={() => edit(stages.filter((x) => x.key !== st.key))}
                                            className="inline-flex size-8 max-md:size-11 items-center justify-center rounded-md text-faint hover:bg-ghost hover:text-risk outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                        >
                                            <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                                        </button>
                                    </span>
                                )}
                            </li>
                        );
                    })}
                </ol>
                <div className="flex flex-wrap items-center gap-3">
                    {stages.length < PIPELINE_STAGES.max ? (
                        <ActionButton variant="ghost" size="sm" onClick={addStage} icon={<i className="fa-solid fa-plus text-[10px]" />} className="max-md:min-h-11">Add a stage</ActionButton>
                    ) : (
                        <span className="text-[12.5px] text-mute">{`A pipeline has at most ${PIPELINE_STAGES.max} stages.`}</span>
                    )}
                    <ReorderHint what="a stage" />
                </div>
                <p className="text-[12.5px] leading-[1.55] text-ink-2">The first stage is always a review and the last always a decision. Those two stay; everything between them is yours.</p>
                <SaveRow
                    count={stagesChanged ? 1 : 0}
                    saving={stagesSaving}
                    saved={stagesSaved}
                    blocked={false}
                    label="Save stages"
                    onSave={() => { void saveStages(); }}
                    onDiscard={() => { setStagesDraft(null); setStagesFailed(null); }}
                    failedTitle="The stages did not save."
                    failed={stagesFailed}
                />
            </SetupSection>

            <SetupSection title="Applying" testId="recruiting-settings">
                <div className="flex flex-col gap-2">
                    <ChoiceCard<SponsorshipMode>
                        name="recruiting-sponsorship"
                        legend="Sponsorship"
                        legendStyle="label"
                        variant="chip"
                        options={SPONSORSHIP_MODES.map((k) => ({ value: k, title: SPONSORSHIP_WORDS[k].title }))}
                        value={sponsorship}
                        onChange={(k) => { setSpon(k); setSaved(false); }}
                    />
                    <p className="text-[12.5px] leading-[1.55] text-ink-2" data-testid="sponsorship-sentence">{SPONSORSHIP_WORDS[sponsorship].sentence}</p>
                </div>
                <Field
                    label="After a decline"
                    error={cooldown === undefined ? `A whole number of days from ${COOLDOWN_BOUNDS.min} to ${COOLDOWN_BOUNDS.max}.` : undefined}
                    hint={cooldown === undefined ? undefined : 'Days before they may apply again. Zero means whenever. The applicant is told the date, and the reason whoever declined it wrote.'}
                >
                    <TextInput inputMode="numeric" maxLength={3} value={cooldownShown} onChange={(e) => { setCooldownText(e.target.value); setSaved(false); }} className="max-w-[120px] tabular-nums" />
                </Field>
                <ChoiceCard<OpeningsModel>
                    name="recruiting-openings"
                    legend="Openings"
                    legendStyle="label"
                    options={OPENINGS_MODELS.map((k) => ({ value: k, title: OPENINGS_WORDS[k].title, sentence: OPENINGS_WORDS[k].sentence }))}
                    value={openingsModel}
                    onChange={(k) => { setOpenings(k); setSaved(false); }}
                    columns={3}
                />
                <SaveRow
                    count={count}
                    saving={saving}
                    saved={saved}
                    blocked={cooldown === undefined}
                    label="Save applying"
                    onSave={() => { void save(); }}
                    onDiscard={discard}
                    failedTitle="Applying did not save."
                    failed={failed}
                />
            </SetupSection>
        </div>
    );
}
