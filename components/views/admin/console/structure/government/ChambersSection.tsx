import React, { useMemo, useState } from 'react';
import { useData } from '../../../../../../contexts/DataContext';
import type { GovStructure } from '../../../../../../lib/governmentReads';
import {
    CHAMBER_LAYOUTS, CHAMBER_LAYOUT_WORDS, Chamber, ChamberKey, ChamberPreview, DEFAULT_CHAMBER_LAYOUT, MonoLabel, Panel, Segmented,
    officeOrderOf, type ChamberLayout, type ChamberSeat,
} from '../../../../../shared/ui';
import { cx } from '../../../../../shared/ui/surface/cx';
import { SaveRow } from '../../publicFace/SectionParts';
import { refusalWords } from '../structureModel';

/**
 * Admin console › Structure › Government › Chambers: how each chamber is drawn on a bill's record, one of four layouts
 * each, hemicycle until chosen. A chamber is a branch with an office that votes on bills. Saved through the switch's own
 * action and gate (`gov:update_feature_config`, gov:admin) into the same settings row, never a migration, sending only the
 * chambers changed (the server lays them over the ones stored); below, the chambers as they would be drawn, coloured by who
 * sits or by office. The page draws it from a landed read only.
 */
const LAYOUT_LINES: Readonly<Record<ChamberLayout, string>> = Object.freeze({
    benches: 'Two benches face across the floor. In a vote, for and against take a side each.',
    hemicycle: 'Rows in a half circle, facing the chair.',
    horseshoe: 'Rows on three sides, open to the chair.',
    round: 'One table, every seat level. Suits a small board.',
});

export interface ChamberRow { id: number; name: string; seats: ChamberSeat[] }

/** The chambers: each branch holding an office that votes on bills (or whose powers this server did not say), its seats. */
function chambersOfStructure(structure: GovStructure): ChamberRow[] {
    return structure.branches
        .filter((b) => b.offices.some((o) => o.powers === undefined || o.powers.vote))
        .map((b) => ({
            id: b.id,
            name: b.name || 'Chamber',
            seats: b.offices.filter((o) => o.powers === undefined || o.powers.vote).flatMap((o) => Array.from({ length: Math.max(o.maxHolders, o.holders.length) }, (_, i) => ({
                key: `${o.id}:${i}`,
                office: o.name || 'Office',
                holder: o.holders[i]?.person?.name ?? (o.holders[i] ? 'A member' : null),
            }))),
        }));
}

export interface ChambersSectionProps {
    structure: GovStructure;
    /** The layouts a landed government bundle holds (by branch id); the page draws this section only once one has. */
    layouts: Readonly<Record<string, ChamberLayout>>;
    /** Read the government again once the save landed. */
    onSaved: () => Promise<void> | void;
}

export default function ChambersSection({ structure, layouts, onSaved }: ChambersSectionProps) {
    const { rpcAction } = useData();
    const chambers = useMemo(() => chambersOfStructure(structure), [structure]);
    const server = useMemo(() => Object.fromEntries(chambers.map((c) => [String(c.id), layouts[String(c.id)] ?? DEFAULT_CHAMBER_LAYOUT])) as Record<string, ChamberLayout>, [chambers, layouts]);
    // Only the admin's own choices: a chamber not chosen here follows what the server holds, so a read landing mid-edit keeps
    // every choice and moves only the untouched chambers.
    const [draft, setDraft] = useState<Record<string, ChamberLayout>>({});
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const [colouring, setColouring] = useState<'holder' | 'office'>('office');
    const layoutOf = (id: number): ChamberLayout => draft[String(id)] ?? server[String(id)] ?? DEFAULT_CHAMBER_LAYOUT;
    const changed = chambers.filter((c) => layoutOf(c.id) !== server[String(c.id)]);
    const count = changed.length;
    // A choice the server now holds (this save's, read back, or another admin's) is no longer the admin's own: settled as the
    // read lands, during render (React's pattern for state that follows a prop), never in an effect.
    const [heldServer, setHeldServer] = useState(server);
    if (heldServer !== server) {
        setHeldServer(server);
        const kept = Object.entries(draft).filter(([id, layout]) => server[id] !== layout);
        if (kept.length !== Object.keys(draft).length) setDraft(Object.fromEntries(kept));
    }

    const save = async () => {
        if (count === 0 || saving) return;
        setSaving(true);
        setFailed(null);
        try {
            // Only the chambers changed: the server lays them over the layouts it holds, so another chamber's is never sent back.
            const chamberLayouts = Object.fromEntries(changed.map((c) => [String(c.id), layoutOf(c.id)]));
            await rpcAction('gov:update_feature_config', { config: { chamberLayouts } });
            setSaved(true);
            await onSaved();
        } catch (err) {
            setFailed(refusalWords(err, 'Try again.'));
        } finally {
            setSaving(false);
        }
    };

    if (chambers.length === 0) {
        return <Panel padding="md" data-testid="gov-chambers-none"><p className="text-[13px] text-mute">No office votes on bills yet. A chamber is drawn once a branch holds one.</p></Panel>;
    }
    const allSeats = chambers.flatMap((c) => c.seats);
    // Offices numbered once over every chamber, so a seat and its key row wear the same hue.
    const officeOrder = officeOrderOf(allSeats);

    return (
        <div className="flex flex-col gap-6" data-testid="gov-chambers">
            <section aria-labelledby="gov-chambers-drawn" className="flex flex-col gap-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <MonoLabel as="h3" size="xs" tone="accent" weight="semibold" id="gov-chambers-drawn">How each chamber is drawn</MonoLabel>
                    <p className="text-[12.5px] text-mute">{chambers.map((c) => `${c.name} · ${c.seats.length === 1 ? '1 seat' : `${c.seats.length} seats`}`).join('  ·  ')}</p>
                </div>
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                    {CHAMBER_LAYOUTS.map((layout) => {
                        const inUse = chambers.some((c) => server[String(c.id)] === layout);
                        return (
                            <Panel key={layout} padding="none" tone={inUse ? 'accent' : 'default'} role="group" aria-labelledby={`gov-layout-${layout}`} className="flex flex-col" data-layout-card={layout}>
                                <div className="border-b border-line-2 bg-well px-3 py-3">
                                    <ChamberPreview layout={layout} seats={Math.max(6, Math.min(24, chambers[0].seats.length))} />
                                </div>
                                <div className="flex flex-1 flex-col gap-3 p-4">
                                    <div>
                                        <div className="flex items-center justify-between gap-2">
                                            <h4 id={`gov-layout-${layout}`} className="text-[15px] font-semibold text-ink">{CHAMBER_LAYOUT_WORDS[layout]}</h4>
                                            {inUse && <MonoLabel size="xs" tone="accent" weight="semibold" className="rounded-md bg-accent-soft px-1.5 py-0.5">In use</MonoLabel>}
                                        </div>
                                        <p className="mt-1 text-[12.5px] leading-[1.45] text-mute">{LAYOUT_LINES[layout]}</p>
                                    </div>
                                    <div className="mt-auto flex flex-col gap-2">
                                        {chambers.map((c) => {
                                            const checked = layoutOf(c.id) === layout;
                                            return (
                                                <label key={c.id} className={cx('flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 text-[13px] md:min-h-9', checked ? 'border-accent-line bg-accent-soft font-semibold text-ink' : 'border-line-strong text-ink-2')}>
                                                    <input
                                                        type="radio"
                                                        name={`gov-chamber-${c.id}`}
                                                        value={layout}
                                                        checked={checked}
                                                        onChange={() => { setDraft((d) => ({ ...d, [String(c.id)]: layout })); setSaved(false); }}
                                                        className="size-4 accent-[var(--color-accent)]"
                                                        data-chamber={c.id}
                                                    />
                                                    {c.name}
                                                </label>
                                            );
                                        })}
                                    </div>
                                </div>
                            </Panel>
                        );
                    })}
                </div>
            </section>

            <Panel as="section" padding="md" aria-labelledby="gov-chambers-preview">
                <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <MonoLabel as="h3" size="xs" tone="accent" weight="semibold" id="gov-chambers-preview">As drawn</MonoLabel>
                    <Segmented size="sm" label="Colour seats by" options={[{ value: 'holder', label: 'Who sits' }, { value: 'office', label: 'Office' }]} value={colouring} onChange={(v) => setColouring(v as 'holder' | 'office')} />
                </div>
                <div className="flex min-w-0 flex-wrap items-end justify-center gap-6">
                    {chambers.map((c) => (
                        <Chamber key={c.id} label={c.name} layout={layoutOf(c.id)} seats={c.seats} colouring={colouring} officeOrder={officeOrder}
                            className={c.seats.length > 10 || chambers.length === 1 ? 'max-w-[600px] flex-[1_1_400px]' : 'flex-[0_1_260px]'}
                            caption={<span className="text-[12px] text-mute">{`${c.seats.filter((s) => s.holder).length} of ${c.seats.length} filled`}</span>}
                            data-testid={`gov-chambers-drawn-${c.id}`} />
                    ))}
                </div>
                <ChamberKey seats={allSeats} colouring={colouring} officeOrder={officeOrder} orientation="row" className="border-t border-line-2 pt-3" data-testid="gov-chambers-key" />
                </div>
            </Panel>

            <div data-testid="gov-chambers-bar">
                {count > 0 && (
                    <p className="mb-2 text-[12.5px] text-mute" data-testid="gov-chambers-changes">
                        {chambers.filter((c) => layoutOf(c.id) !== server[String(c.id)])
                            .map((c) => `${c.name}: ${CHAMBER_LAYOUT_WORDS[layoutOf(c.id)].toLowerCase()}, was ${CHAMBER_LAYOUT_WORDS[server[String(c.id)]].toLowerCase()}`)
                            .join('. ')}
                    </p>
                )}
                <SaveRow
                    count={count}
                    saving={saving}
                    saved={saved}
                    blocked={false}
                    label="Save layouts"
                    onSave={() => { void save(); }}
                    onDiscard={() => { setDraft({}); setFailed(null); setSaved(false); }}
                    failedTitle="The layouts were not saved"
                    failed={failed}
                />
            </div>
        </div>
    );
}
