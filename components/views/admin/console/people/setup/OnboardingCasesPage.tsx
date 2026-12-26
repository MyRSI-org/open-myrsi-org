import React, { useCallback, useState } from 'react';
import { useAuth } from '../../../../../../contexts/AuthContext';
import { useData } from '../../../../../../contexts/DataContext';
import { CASE_KINDS, CHECKLIST_LABEL_MAX, OVERRIDE_RECUSAL_PERMISSION, defaultTierChoices, type CaseKind, type CaseTier } from '../../../../../../lib/peopleOps';
import { RECUSAL_SCOPES, RECUSAL_SCOPE_WORDS, type RecusalScope } from '../../../../../../lib/recusalWords';
import { ActionButton, ChoiceCard, Field, Select, TextInput } from '../../../../../shared/ui';
import ConsolePage from '../../shell/ConsolePage';
import type { ConsolePageRenderProps } from '../../registry/types';
import { SaveRow } from '../../publicFace/SectionParts';
import {
    CASE_KIND_WORDS, PROBATION_BOUNDS, SLA_BOUNDS, STALE_SETTINGS_WORDS, TIER_WORDS, daysOf, setupCode, setupWords, type PeopleSetup,
} from './setupModel';
import { MoveButtons, ReorderHint, SetupBody, SetupSection } from './SetupParts';
import { ROW_CLASS, usePeopleSetup, useReorder } from './setupHooks';

/**
 * Admin Console › People › Onboarding and cases: the probation length a new member's onboarding runs, the checklist they work
 * through, the tier each kind of case opens at, how many days a case may wait before it reads overdue (the SLA), and how far
 * up the chain of command leads stay out of a member's cases (the recusal scope: Whole chain, the default, or Direct lead
 * only; the people a case names stay out under either). Direct lead only is chosen by someone who may lift a recusal
 * (`hr:case:override_recusal`); without it the whole chain is read, never offered as a choice, and an org already on Direct
 * lead only can still be put back on the whole chain.
 *
 * Every save here is ONE compare-and-set on `hr_settings.version` (people_ops_setup's `version`): the probation and the
 * case defaults and the recusal scope through `hr:update_settings` (only the fields changed), the checklist through `hr:set_checklist` (the
 * whole live list in order: an item taken off is archived, never deleted, so a member's ticks keep their line). A 409
 * STALE_SETTINGS drops the draft, reads again and says so; any other refusal is said in the server's words.
 */
export default function OnboardingCasesPage({ page }: ConsolePageRenderProps) {
    const setup = usePeopleSetup();
    return (
        <ConsolePage page={page} width="narrow" explainer="How long a new member's probation runs, what they work through, and how each kind of case starts.">
            <SetupBody setup={setup}>{(data) => <OnboardingCases data={data} reload={setup.retry} />}</SetupBody>
        </ConsolePage>
    );
}

/** One save row's state and its compare-and-set save (the stale answer said in the page's words). */
function useSettingsSave(reload: () => Promise<void>) {
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const run = async (send: () => Promise<unknown>, discard: () => void, fallback: string) => {
        setSaving(true);
        setFailed(null);
        try {
            await send();
            discard();
            await reload();
            setSaved(true);
        } catch (err) {
            if (setupCode(err) === 'STALE_SETTINGS') {
                discard();
                await reload();
                setFailed(STALE_SETTINGS_WORDS);
            } else {
                setFailed(setupWords(err, fallback));
            }
        } finally {
            setSaving(false);
        }
    };
    return { saving, saved, failed, setSaved, setFailed, run };
}

interface ItemDraft { key: string; id: string | null; label: string }
let newItemSeq = 0;

function OnboardingCases({ data, reload }: { data: PeopleSetup; reload: () => Promise<void> }) {
    const { rpcAction } = useData();
    const { hasPermission } = useAuth();
    const s = data.settings;

    // ── Probation ──
    const probationSave = useSettingsSave(reload);
    const [probationText, setProbationText] = useState<string | null>(null);
    const probationShown = probationText ?? String(s.probationDays);
    const probation = daysOf(probationShown, PROBATION_BOUNDS);
    const probationCount = probation === undefined ? 1 : probation !== s.probationDays ? 1 : 0;

    // ── The checklist ──
    const checklistSave = useSettingsSave(reload);
    const [itemsDraft, setItemsDraft] = useState<ItemDraft[] | null>(null);
    const fromServer = useCallback((): ItemDraft[] => data.checklist.map((i) => ({ key: i.id, id: i.id, label: i.label })), [data.checklist]);
    const items = itemsDraft ?? fromServer();
    const itemsChanged = itemsDraft !== null
        && (itemsDraft.length !== data.checklist.length || itemsDraft.some((d, i) => d.id !== data.checklist[i].id || d.label !== data.checklist[i].label));
    const badItem = items.some((i) => i.label.trim() === '' || i.label.trim().length > CHECKLIST_LABEL_MAX);
    const editItems = (next: ItemDraft[]) => { setItemsDraft(next); checklistSave.setSaved(false); };
    const moveItem = useCallback((key: string, step: -1 | 1) => {
        setItemsDraft((prev) => {
            const list = prev ?? fromServer();
            const at = list.findIndex((i) => i.key === key);
            const to = at + step;
            if (at < 0 || to < 0 || to >= list.length) return list;
            const next = [...list];
            const [it] = next.splice(at, 1);
            next.splice(to, 0, it);
            return next;
        });
    }, [fromServer]);
    const dropItem = useCallback((from: string, to: string) => {
        setItemsDraft((prev) => {
            const list = prev ?? fromServer();
            const a = list.findIndex((i) => i.key === from);
            const b = list.findIndex((i) => i.key === to);
            if (a < 0 || b < 0) return list;
            const next = [...list];
            const [it] = next.splice(a, 1);
            next.splice(b, 0, it);
            return next;
        });
    }, [fromServer]);
    const keyOf = useCallback((i: ItemDraft) => i.key, []);
    const { rowProps } = useReorder(keyOf, moveItem, dropItem);

    // ── Cases ──
    const casesSave = useSettingsSave(reload);
    const [tierDraft, setTierDraft] = useState<Partial<Record<CaseKind, CaseTier>>>({});
    const [slaText, setSlaText] = useState<string | null>(null);
    const slaShown = slaText ?? String(s.caseSlaDays);
    const sla = daysOf(slaShown, SLA_BOUNDS);
    const tierChanges: Partial<Record<CaseKind, CaseTier>> = {};
    for (const kind of CASE_KINDS) {
        const t = tierDraft[kind];
        if (t !== undefined && t !== s.defaultTiers[kind]) tierChanges[kind] = t;
    }
    const casesCount = Object.keys(tierChanges).length + (sla === undefined ? 1 : sla !== s.caseSlaDays ? 1 : 0);

    // ── Recusal ──
    const recusalSave = useSettingsSave(reload);
    const [scopeDraft, setScopeDraft] = useState<RecusalScope | null>(null);
    const scope = scopeDraft ?? s.recusalScope;
    const mayNarrow = hasPermission(OVERRIDE_RECUSAL_PERMISSION);
    const mayChooseScope = mayNarrow || s.recusalScope === 'direct';

    return (
        <div className="flex flex-col gap-5" data-testid="console-onboarding">
            <SetupSection title="Probation" testId="onboarding-probation">
                <Field
                    label="Probation length"
                    error={probation === undefined ? `A whole number of days from ${PROBATION_BOUNDS.min} to ${PROBATION_BOUNDS.max}.` : undefined}
                    hint={probation === undefined ? undefined : 'Days, from the day someone starts their onboarding. A track already running keeps its end date.'}
                >
                    <TextInput inputMode="numeric" maxLength={3} value={probationShown} onChange={(e) => { setProbationText(e.target.value); probationSave.setSaved(false); }} className="max-w-[120px] tabular-nums" />
                </Field>
                <SaveRow
                    count={probationCount}
                    saving={probationSave.saving}
                    saved={probationSave.saved}
                    blocked={probation === undefined}
                    label="Save probation"
                    onSave={() => { void probationSave.run(() => rpcAction('hr:update_settings', { baseVersion: s.version, probationDays: probation }), () => setProbationText(null), 'Nothing changed. Try again in a moment.'); }}
                    onDiscard={() => { setProbationText(null); probationSave.setFailed(null); }}
                    failedTitle="Probation did not save."
                    failed={probationSave.failed}
                />
            </SetupSection>

            <SetupSection title="The checklist" meta={`${items.length} ${items.length === 1 ? 'item' : 'items'}`} testId="onboarding-checklist">
                <p className="text-[12.5px] leading-[1.55] text-ink-2">What a new member works through, ticked by whoever runs their onboarding or their sponsor. An item you take off is archived: ticks already given keep their line.</p>
                {items.length === 0 ? (
                    <p className="text-[12.5px] text-mute">No checklist yet.</p>
                ) : (
                    <ol className="flex flex-col gap-2" aria-label="The checklist">
                        {items.map((it, i) => {
                            const props = rowProps(it, true);
                            const name = it.label.trim() || `Item ${i + 1}`;
                            return (
                                <li key={it.key} {...props} aria-label={name} className={ROW_CLASS(!!props['data-dragging'])} data-item={it.label}>
                                    <span className="flex w-8 items-center gap-1.5 font-mono text-[12px] tabular-nums text-faint">
                                        <i className="fa-solid fa-grip-vertical cursor-grab text-[10px]" aria-hidden="true" />
                                        {i + 1}
                                    </span>
                                    <span className="min-w-[12rem] flex-1">
                                        <TextInput aria-label={`Item ${i + 1}`} value={it.label} maxLength={CHECKLIST_LABEL_MAX} onChange={(e) => editItems(items.map((x) => (x.key === it.key ? { ...x, label: e.target.value } : x)))} />
                                    </span>
                                    <span className="ml-auto flex items-center">
                                        <MoveButtons name={name} canUp={i > 0} canDown={i < items.length - 1} onMove={(step) => { moveItem(it.key, step); checklistSave.setSaved(false); }} />
                                        <button
                                            type="button"
                                            aria-label={`Remove ${name}`}
                                            onClick={() => editItems(items.filter((x) => x.key !== it.key))}
                                            className="inline-flex size-8 max-md:size-11 items-center justify-center rounded-md text-faint hover:bg-ghost hover:text-risk outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                        >
                                            <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                                        </button>
                                    </span>
                                </li>
                            );
                        })}
                    </ol>
                )}
                <div className="flex flex-wrap items-center gap-3">
                    <ActionButton
                        variant="ghost"
                        size="sm"
                        icon={<i className="fa-solid fa-plus text-[10px]" />}
                        className="max-md:min-h-11"
                        onClick={() => { newItemSeq += 1; editItems([...items, { key: `new-${newItemSeq}`, id: null, label: '' }]); }}
                    >
                        Add an item
                    </ActionButton>
                    {items.length > 1 && <ReorderHint what="an item" />}
                </div>
                <SaveRow
                    count={itemsChanged ? 1 : 0}
                    saving={checklistSave.saving}
                    saved={checklistSave.saved}
                    blocked={badItem}
                    label="Save checklist"
                    onSave={() => {
                        void checklistSave.run(
                            () => rpcAction('hr:set_checklist', { baseVersion: s.version, items: items.map((i) => ({ ...(i.id ? { id: i.id } : {}), label: i.label.trim() })) }),
                            () => setItemsDraft(null),
                            'The checklist did not save. Try again.',
                        );
                    }}
                    onDiscard={() => { setItemsDraft(null); checklistSave.setFailed(null); }}
                    failedTitle="The checklist did not save."
                    failed={checklistSave.failed ?? (badItem && itemsChanged ? `Give each item a name of up to ${CHECKLIST_LABEL_MAX} characters.` : null)}
                />
            </SetupSection>

            <SetupSection title="Cases" testId="onboarding-cases">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {CASE_KINDS.map((kind) => (
                        <Field key={kind} label={CASE_KIND_WORDS[kind]} hint="The tier a new case of this kind opens at.">
                            <Select value={tierDraft[kind] ?? s.defaultTiers[kind]} onChange={(e) => { setTierDraft((d) => ({ ...d, [kind]: e.target.value as CaseTier })); casesSave.setSaved(false); }}>
                                {defaultTierChoices(kind).map((t) => <option key={t} value={t}>{TIER_WORDS[t]}</option>)}
                            </Select>
                        </Field>
                    ))}
                </div>
                <p className="text-[12px] leading-[1.5] text-mute">A case someone files about themselves opens at most Restricted; only conduct may open Sealed.</p>
                <Field
                    label="Response time"
                    error={sla === undefined ? `A whole number of days from ${SLA_BOUNDS.min} to ${SLA_BOUNDS.max}.` : undefined}
                    hint={sla === undefined ? undefined : 'Days a case may wait on its holder before it reads overdue.'}
                >
                    <TextInput inputMode="numeric" maxLength={2} value={slaShown} onChange={(e) => { setSlaText(e.target.value); casesSave.setSaved(false); }} className="max-w-[120px] tabular-nums" />
                </Field>
                <SaveRow
                    count={casesCount}
                    saving={casesSave.saving}
                    saved={casesSave.saved}
                    blocked={sla === undefined}
                    label="Save cases"
                    onSave={() => {
                        const send: Record<string, unknown> = { baseVersion: s.version };
                        if (Object.keys(tierChanges).length > 0) send.defaultTiers = tierChanges;
                        if (sla !== undefined && sla !== s.caseSlaDays) send.caseSlaDays = sla;
                        void casesSave.run(() => rpcAction('hr:update_settings', send), () => { setTierDraft({}); setSlaText(null); }, 'Nothing changed. Try again in a moment.');
                    }}
                    onDiscard={() => { setTierDraft({}); setSlaText(null); casesSave.setFailed(null); }}
                    failedTitle="The case defaults did not save."
                    failed={casesSave.failed}
                />
            </SetupSection>

            <SetupSection title="Recusal" testId="onboarding-recusal">
                {mayChooseScope ? (
                    <ChoiceCard<RecusalScope>
                        name="onboarding-recusal-scope"
                        legend="Chain of command"
                        legendStyle="label"
                        options={RECUSAL_SCOPES.map((k) => ({ value: k, title: RECUSAL_SCOPE_WORDS[k].label, sentence: RECUSAL_SCOPE_WORDS[k].detail }))}
                        value={scope}
                        onChange={(k) => { setScopeDraft(k); recusalSave.setSaved(false); }}
                    />
                ) : (
                    <p className="text-[13px] leading-[1.55] text-ink-2" data-testid="onboarding-recusal-read">{RECUSAL_SCOPE_WORDS[s.recusalScope].label}. {RECUSAL_SCOPE_WORDS[s.recusalScope].detail}</p>
                )}
                <p className="text-[12px] leading-[1.5] text-mute">Anyone a case names stays out of it either way.{mayNarrow ? '' : ' Only someone who may lift a recusal can choose direct lead only.'}</p>
                {/* Kept while a save is said: putting the org back on the whole chain takes the choice away from who made it. */}
                {(mayChooseScope || recusalSave.saving || recusalSave.saved || recusalSave.failed !== null) && (
                    <SaveRow
                        count={scope !== s.recusalScope ? 1 : 0}
                        saving={recusalSave.saving}
                        saved={recusalSave.saved}
                        blocked={false}
                        label="Save recusal"
                        onSave={() => { void recusalSave.run(() => rpcAction('hr:update_settings', { baseVersion: s.version, recusalScope: scope }), () => setScopeDraft(null), 'Nothing changed. Try again in a moment.'); }}
                        onDiscard={() => { setScopeDraft(null); recusalSave.setFailed(null); }}
                        failedTitle="Recusal did not save."
                        failed={recusalSave.failed}
                    />
                )}
            </SetupSection>
        </div>
    );
}
