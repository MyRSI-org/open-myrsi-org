import React from 'react';
import { useMembers } from '../../../contexts/MembersContext';
import { useAuth } from '../../../contexts/AuthContext';
import { WikiPage } from '../../../types';
import { WIKI_DOCTRINE_STATUSES, WIKI_FACTS_MAX, WIKI_SUMMARY_MAX, type WikiDoctrineStatus } from '../../../lib/wiki/vocab';
import Field, { Select, TextArea, TextInput } from '../../shared/ui/surface/Field';
import ChoiceCard from '../../shared/ui/surface/ChoiceCard';
import ImageField from '../../shared/ui/surface/ImageField';
import ActionButton from '../../shared/ui/surface/ActionButton';
import WikiClassifyPanel from './editor/WikiClassifyPanel';
import { WIKI_TEMPLATE_CHOICES, type WikiSettingsValue } from './editor/wikiAuthoringModel';
import { DOCTRINE_STATUS_WORDS, classificationWords } from './reader/wikiReaderModel';
import { HOUSE_RULE_SCREENS, answersOnScreen, houseRuleScreenLabel } from '../../../lib/help/houseRuleScreens';
import { HOUSE_RULE_ANSWERS_MAX } from '../../../lib/help/houseRules';
import { helpAnswerById } from '../../../lib/help/answers';

/**
 * A page's settings. On a page the whole panel; on New page (`mode="new"`, Wiki Redesign 1c) the place and the
 * classification alone, since the template is New page's own cards. Only what the writer may set is drawn: levels up to
 * their own clearance, the caveats they hold; a reference page has no cover, a status is a doctrine page's.
 */
interface WikiPageSettingsProps {
    value: WikiSettingsValue;
    onChange: (patch: Partial<WikiSettingsValue>) => void;
    /** The page being edited (its own place and the pages under it are never a parent). */
    page?: WikiPage | null;
    allPages: WikiPage[];
    mode?: 'page' | 'new';
}

/** The level names an org that named none reads (v15's). */
const DEFAULT_LEVELS: Array<{ level: number; name: string; description?: string }> = [
    { level: 0, name: 'Open to all members' }, { level: 1, name: 'Restricted' }, { level: 2, name: 'Confidential' },
    { level: 3, name: 'Secret' }, { level: 4, name: 'Top secret' },
];

const LABEL = 'm-0 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint';

const WikiPageSettings: React.FC<WikiPageSettingsProps> = ({ value, onChange, page, allPages, mode = 'page' }) => {
    const { securityClearances, limitingMarkers } = useMembers();
    const { currentUser } = useAuth();
    const writerLevel = currentUser?.clearanceLevel?.level ?? 0;
    const held = new Set((currentUser?.limitingMarkers ?? []).map((m) => m.id));

    const descendants = (id: string): Set<string> => {
        const out = new Set<string>();
        const walk = (pid: string) => {
            for (const c of allPages) if (c.parentPageId === pid && !out.has(c.id)) { out.add(c.id); walk(c.id); }
        };
        walk(id);
        return out;
    };
    const excluded = page ? new Set([page.id, ...descendants(page.id)]) : new Set<string>();
    // A page is never moved under one listed apart (Elsewhere: the server refuses it), so only its own parent stays offered;
    // a new page may go there.
    const parents = allPages.filter((p) => !excluded.has(p.id) && (mode !== 'page' || !p.elsewhere || p.id === page?.parentPageId));

    const levels = (securityClearances.length > 0 ? securityClearances.map((c) => ({ level: c.level, name: c.name, description: c.description })) : DEFAULT_LEVELS)
        .filter((c) => c.level <= Math.max(writerLevel, value.classificationLevel));
    if (!levels.some((c) => c.level === 0)) levels.unshift({ level: 0, name: 'Open to all members' });
    const caveats = limitingMarkers.filter((m) => held.has(m.id) || value.markerIds.includes(m.id));
    const stamp = classificationWords(value.classificationLevel, limitingMarkers.filter((m) => value.markerIds.includes(m.id)), securityClearances);
    const toggleCaveat = (id: number) => onChange({
        markerIds: value.markerIds.includes(id) ? value.markerIds.filter((x) => x !== id) : [...value.markerIds, id],
    });

    const setFact = (n: number, patch: Partial<{ label: string; value: string }>) =>
        onChange({ facts: value.facts.map((f, i) => (i === n ? { ...f, ...patch } : f)) });

    return (
        <section className="flex flex-col gap-5 rounded-xl border border-line-2 bg-panel p-4 md:p-5" aria-label="Page settings" data-wiki-settings={mode}>
            <h2 className="m-0 text-[13px] font-semibold text-accent">Page settings</h2>

            {mode === 'page' && (
                <div className="flex flex-col gap-4">
                    <ChoiceCard
                        name="wiki-settings-template"
                        legend="Template"
                        legendStyle="label"
                        variant="chip"
                        chipCase="sentence"
                        options={WIKI_TEMPLATE_CHOICES.map((t) => ({ value: t.value, title: t.title, icon: t.icon }))}
                        value={value.template}
                        onChange={(template) => onChange({ template })}
                    />
                    <p className="m-0 -mt-2 text-[12px] text-mute">A template changes the frame above the words, never the words.</p>
                    <Field label="Summary" hint="One or two lines under the title." aside={`${value.summary.length}/${WIKI_SUMMARY_MAX}`}>
                        <TextArea value={value.summary} rows={2} maxLength={WIKI_SUMMARY_MAX} onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => onChange({ summary: e.target.value })} />
                    </Field>
                    {value.template !== 'reference' && (
                        <ImageField
                            label="Cover"
                            feature="wiki"
                            preview="landscape"
                            dropLabel="Drop a cover image"
                            value={value.coverImageUrl}
                            onChange={(coverImageUrl) => onChange({ coverImageUrl })}
                        />
                    )}
                    {value.template === 'doctrine' && (
                        <ChoiceCard<WikiDoctrineStatus>
                            name="wiki-settings-status"
                            legend="Status"
                            legendStyle="label"
                            variant="chip"
                            options={WIKI_DOCTRINE_STATUSES.map((s) => ({ value: s, title: DOCTRINE_STATUS_WORDS[s].words }))}
                            value={value.doctrineStatus}
                            onChange={(doctrineStatus) => onChange({ doctrineStatus })}
                        />
                    )}
                    <div className="flex flex-col gap-2" data-wiki-facts="">
                        <p className={LABEL}>{value.template === 'lore' ? 'In this story' : 'At a glance'}</p>
                        {value.facts.map((f, n) => (
                            <div key={f.key} className="grid grid-cols-[1fr_2fr_auto] items-center gap-2">
                                <TextInput aria-label={`Fact ${n + 1} label`} value={f.label} maxLength={60} placeholder="Label" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFact(n, { label: e.target.value })} />
                                <TextInput aria-label={`Fact ${n + 1} value`} value={f.value} maxLength={200} placeholder="Value" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFact(n, { value: e.target.value })} />
                                <ActionButton variant="ghost" size="sm" aria-label={`Remove fact ${n + 1}`} icon={<i className="fa-solid fa-xmark" aria-hidden="true" />} onClick={() => onChange({ facts: value.facts.filter((_, i) => i !== n) })} />
                            </div>
                        ))}
                        {value.facts.length < WIKI_FACTS_MAX && (
                            <ActionButton variant="ghost" size="sm" className="self-start" icon={<i className="fa-solid fa-plus" aria-hidden="true" />} onClick={() => onChange({ facts: [...value.facts, { label: '', value: '', key: `f${value.facts.reduce((m, x) => Math.max(m, Number(x.key.slice(1)) || 0), 0) + 1}` }] })}>
                                Add a fact
                            </ActionButton>
                        )}
                    </div>
                    <Field label="Reading time" hint="In minutes. Leave it empty to count it from the words.">
                        <TextInput inputMode="numeric" value={value.readingMinutes} maxLength={3} onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange({ readingMinutes: e.target.value })} className="max-w-[120px]" />
                    </Field>
                </div>
            )}

            <div className="flex flex-col gap-3">
                <ChoiceCard
                    name="wiki-settings-level"
                    legend="Classification"
                    legendStyle="label"
                    density="compact"
                    columns={3}
                    options={levels.map((c) => ({
                        value: String(c.level),
                        title: <span><span className="mr-1.5 font-mono text-[11px] font-semibold text-faint group-data-checked/choice:text-accent">L{c.level}</span>{c.name}</span>,
                        sentence: c.description ? <span className="font-mono text-[10.5px] text-mute">{c.description}</span> : undefined,
                    }))}
                    value={String(value.classificationLevel)}
                    onChange={(level) => onChange({ classificationLevel: Number(level) })}
                />
                {caveats.length > 0 && (
                    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
                        <legend className={`${LABEL} mb-2`}>Caveats</legend>
                        <div className="flex flex-wrap gap-2">
                            {caveats.map((m) => {
                                const on = value.markerIds.includes(m.id);
                                return (
                                    <button
                                        key={m.id}
                                        type="button"
                                        aria-pressed={on}
                                        onClick={() => toggleCaveat(m.id)}
                                        className={`inline-flex items-baseline gap-1.5 rounded-md border px-2.5 py-1.5 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line max-md:min-h-11 max-md:items-center ${on ? 'border-warn/50 bg-warn/10 text-warn' : 'border-line bg-well text-mute hover:text-ink'}`}
                                    >
                                        <span className="font-mono text-[11.5px] font-semibold">{m.code || m.name}</span>
                                        {m.code && m.name && m.name !== m.code && <>{' '}<span className="text-[11.5px] opacity-80">{m.name}</span></>}
                                    </button>
                                );
                            })}
                        </div>
                    </fieldset>
                )}
                <div className="flex flex-col gap-2" data-wiki-settings-stamp="">
                    <p className={LABEL}>As it stamps on the page</p>
                    <p className="m-0 rounded-md border border-line-2 bg-well px-3 py-2 font-mono text-[11.5px] font-semibold uppercase tracking-[0.1em] text-ink">{stamp}</p>
                </div>
                <WikiClassifyPanel level={value.classificationLevel} caveatIds={value.markerIds} />
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <Field label="Parent page" hint={value.menuStructureLocked ? 'Its place is locked. Unlock it below to move it.' : undefined}>
                        <Select value={value.parentPageId ?? ''} disabled={value.menuStructureLocked} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => onChange({ parentPageId: e.target.value || null })}>
                            <option value="">At the top</option>
                            {parents.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                        </Select>
                    </Field>
                </div>
            </div>

            {mode === 'page' && <HouseRuleFields value={value} onChange={onChange} />}

            {mode === 'page' && (
                <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-line-2 bg-well p-3">
                    <input type="checkbox" checked={value.menuStructureLocked} onChange={(e) => onChange({ menuStructureLocked: e.target.checked })} className="mt-0.5 size-4 accent-accent" />
                    <span className="min-w-0">
                        <span className="block text-[12.5px] font-semibold text-ink">Lock its place</span>
                        <span className="mt-0.5 block text-[12px] leading-snug text-mute">It cannot be moved under another page. It can still be reordered beside its siblings.</span>
                    </span>
                </label>
            )}
        </section>
    );
};

/**
 * The page as a house rule. Show this in Help, the screen it is pinned to and the answers on that screen it sits under (at most
 * five). The help panel shows it to anyone cleared to read the page (the Wiki's read rule).
 */
function HouseRuleFields({ value, onChange }: { value: WikiSettingsValue; onChange: (patch: Partial<WikiSettingsValue>) => void }) {
    const show = value.showInHelp === true;
    const screen = value.helpScreen ?? '';
    const chosen = value.helpAnswers ?? [];
    const offered = screen === '' ? [] : answersOnScreen(screen);
    const toggle = (id: string) => onChange({ helpAnswers: chosen.includes(id) ? chosen.filter((a) => a !== id) : [...chosen, id] });
    return (
        <div className="flex flex-col gap-3 rounded-lg border border-line-2 bg-well p-3" data-wiki-house-rule="">
            <label className="flex cursor-pointer items-start gap-3">
                <input type="checkbox" checked={show} onChange={(e) => onChange({ showInHelp: e.target.checked })} className="mt-0.5 size-4 accent-accent" />
                <span className="min-w-0">
                    <span className="block text-[12.5px] font-semibold text-ink">Show this in Help</span>
                    <span className="mt-0.5 block text-[12px] leading-snug text-mute">It shows in that screen&apos;s help panel, to anyone cleared to read this page.</span>
                </span>
            </label>
            {show && (
                <Field label="Pin it to a screen">
                    <Select value={screen} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => onChange({ helpScreen: e.target.value, helpAnswers: [] })}>
                        <option value="">Choose a screen</option>
                        {HOUSE_RULE_SCREENS.map((v) => <option key={v} value={v}>{houseRuleScreenLabel(v)}</option>)}
                    </Select>
                </Field>
            )}
            {show && offered.length > 0 && (
                <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
                    <legend className={`${LABEL} mb-2`}>The answers it sits under</legend>
                    {offered.map((id) => {
                        const on = chosen.includes(id);
                        const full = !on && chosen.length >= HOUSE_RULE_ANSWERS_MAX;
                        if (full) return null;
                        return (
                            <label key={id} className="flex min-h-11 cursor-pointer items-center gap-3 md:min-h-0">
                                <input type="checkbox" checked={on} onChange={() => toggle(id)} className="size-4 accent-accent" />
                                <span className="text-[12.5px] text-ink">{helpAnswerById(id)?.title ?? id}</span>
                            </label>
                        );
                    })}
                </fieldset>
            )}
        </div>
    );
}

export default WikiPageSettings;
