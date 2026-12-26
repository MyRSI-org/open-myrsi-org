import React, { useMemo, useState } from 'react';
import { useData } from '../../../../../../contexts/DataContext';
import { useNotification } from '../../../../../../contexts/NotificationContext';
import { GOVERNMENT_TEMPLATES, governmentTypeLabel } from '../../../../../../lib/governmentTemplates';
import { ActionButton, Banner, Field, MonoLabel, Select, Switch, TextArea, TextInput } from '../../../../../shared/ui';
import { SaveRow } from '../../publicFace/SectionParts';
import { useSectionDraft } from '../../publicFace/useSectionDraft';
import { refusalWords } from '../structureModel';
import { GOV_SECTIONS, sameSections, sectionsOn, tabsToSend } from './governmentConsoleModel';

/**
 * Setup (1c, the console's Government page): the government's name, its type (in the one label map's words, a type the
 * founding list no longer offers kept and named), its description, and the sections members see (hidden, never greyed:
 * a section turned off leaves the module bar and ⌘K). The console's one save row (SaveRow: what is unsaved, Discard, the
 * page's one Save) sends ONLY the fields changed here (`gov:upsert_config` writes only what it is sent), and an unsaved
 * draft waits while you look at another tab (the console's draft store, keyed by the page: its tab carries the Unsaved
 * mark). Whether Government is on is a fact here: Admin › Modules is its one switch (the page leaves the console with the
 * module, so a switch here could turn Government off and never back on).
 *
 * `unnamed`: offices stand but no government was ever saved (v15 built offices without one). The form starts empty and its
 * Save names the government, which sets it up and changes nothing else (`gov:upsert_config` creates the row).
 */
export interface SetupServer {
    name: string;
    governmentType: string;
    description: string;
    /** The stored section set as the switches show it (Overview always on). */
    sections: string;
}

interface SetupSectionProps {
    server: SetupServer;
    /** Read the government again once the save landed. */
    onSaved: () => void | Promise<void>;
    /** The Modules page, when this viewer may open it. */
    onOpenModules: (() => void) | null;
    /** Offices stand but no government was ever saved: the form starts empty and its Save sets the government up. */
    unnamed?: boolean;
}

export const SETUP_DRAFT_KEY = 'structure.government';
const NAME_MAX = 100;
const DESCRIPTION_MAX = 1000;

export default function SetupSection({ server, onSaved, onOpenModules, unnamed = false }: SetupSectionProps) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const { draft, set, changed, discard, settle } = useSectionDraft<SetupServer>(server, SETUP_DRAFT_KEY);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);

    // The type choices: the founding list's shapes, and the government's own type when the list no longer has it.
    const types = useMemo(() => {
        const ids = GOVERNMENT_TEMPLATES.map((t) => t.id as string);
        return ids.includes(server.governmentType) ? ids : [server.governmentType, ...ids];
    }, [server.governmentType]);
    const on = draft.sections.split(',').filter(Boolean);
    const toggle = (key: string, next: boolean) => {
        const set2 = new Set(on);
        if (next) set2.add(key); else set2.delete(key);
        set('sections', sectionsOn([...set2]).join(','));
        setSaved(false);
    };
    const nameProblem = draft.name.trim() === '' ? 'The government needs a name.' : null;
    const count = changed.size;

    const save = async () => {
        if (nameProblem) return;
        const config: Record<string, unknown> = {};
        if (changed.has('name')) config.name = draft.name.trim();
        if (changed.has('governmentType')) config.governmentType = draft.governmentType;
        if (changed.has('description')) config.description = draft.description.trim();
        if (changed.has('sections') && !sameSections(draft.sections.split(','), server.sections.split(','))) config.tabs = tabsToSend(on);
        if (Object.keys(config).length === 0) { settle(); return; }
        setSaving(true);
        setFailed(null);
        try {
            await rpcAction('gov:upsert_config', { config });
            addToast('Setup saved', null, '', { variant: 'success' });
            settle();
            setSaved(true);
            await onSaved();
        } catch (err) {
            setFailed(refusalWords(err, 'Try again.'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="flex flex-col gap-5" data-testid="gov-setup">
            <Banner
                tone="ok"
                title="Government is on"
                action={onOpenModules
                    ? <ActionButton variant="link" size="sm" onClick={onOpenModules} className="max-md:min-h-11">Open Modules</ActionButton>
                    : undefined}
                data-testid="gov-setup-switch"
            >
                {onOpenModules
                    ? 'Members who can see Government find it in the sidebar. It is switched on and off in Modules.'
                    : 'Members who can see Government find it in the sidebar. It is switched on and off in Admin console › Modules.'}
            </Banner>

            {unnamed && (
                <Banner tone="warn" variant="boxed" title="The government has no name yet" data-testid="gov-setup-unnamed">
                    Its offices stand as they are. Save a name and it is set up, with nothing else changed.
                </Banner>
            )}

            <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
                <section className="flex flex-col gap-4 rounded-xl border border-line bg-panel p-4 md:p-5" aria-label="The government">
                    <MonoLabel as="h3" size="xs" tone="accent" weight="semibold">The government</MonoLabel>
                    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_260px]">
                        <Field label="Name" required error={changed.has('name') ? nameProblem : null}>
                            <TextInput value={draft.name} onChange={(e) => { set('name', e.target.value); setSaved(false); }} maxLength={NAME_MAX} placeholder="The Republic of the Verse" autoComplete="off" data-testid="gov-setup-name" />
                        </Field>
                        <Field label="Type" hint="What members see beside the name.">
                            <Select value={draft.governmentType} onChange={(e) => { set('governmentType', e.target.value); setSaved(false); }} data-testid="gov-setup-type">
                                {types.map((t) => <option key={t} value={t}>{governmentTypeLabel(t)}</option>)}
                            </Select>
                        </Field>
                    </div>
                    <Field label="Description" hint="One or two sentences on the government's front page.">
                        <TextArea value={draft.description} onChange={(e) => { set('description', e.target.value); setSaved(false); }} maxLength={DESCRIPTION_MAX} rows={3} data-testid="gov-setup-description" />
                    </Field>
                </section>

                <section className="flex flex-col gap-1 rounded-xl border border-line bg-panel p-4 md:p-5" aria-label="Sections members see">
                    <MonoLabel as="h3" size="xs" tone="accent" weight="semibold">Sections members see</MonoLabel>
                    <p className="mb-2 mt-1 text-[13px] leading-[1.55] text-ink-2">A section turned off leaves the menu for everyone. Nothing in it is deleted, and its records still open from a link, so a vote under way can still be cast.</p>
                    <div className="divide-y divide-line-2" data-testid="gov-setup-sections">
                        {GOV_SECTIONS.map((s) => s.key === 'overview'
                            ? (
                                <div key={s.key} className="flex items-center justify-between gap-3 py-3">
                                    <span className="text-[13.5px] font-medium text-ink">Overview</span>
                                    <span className="text-[12px] text-mute">Always shown</span>
                                </div>
                            )
                            : (
                                <Switch
                                    key={s.key}
                                    className="py-3"
                                    label={s.label}
                                    checked={on.includes(s.key)}
                                    onChange={(next) => toggle(s.key, next)}
                                    data-section={s.key}
                                />
                            ))}
                    </div>
                </section>

                <div data-testid="gov-setup-bar">
                    <SaveRow
                        count={count}
                        saving={saving}
                        saved={saved}
                        blocked={nameProblem !== null}
                        label="Save setup"
                        onSave={() => { void save(); }}
                        onDiscard={() => { discard(); setFailed(null); setSaved(false); }}
                        failedTitle="The setup was not saved"
                        failed={failed}
                    />
                </div>
            </form>
        </div>
    );
}
