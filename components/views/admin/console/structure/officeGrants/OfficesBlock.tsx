import React, { useId } from 'react';
import type { OfficeGrantsEditorOffice, OfficeGrantsEditorRead } from '../../../../../../lib/officeGrantContracts';
import { Chip, MonoLabel, Panel } from '../../../../../shared/ui';
import { cx } from '../../../../../shared/ui/surface/cx';
import { namedState, wordsFor } from './officeGrantsModel';
import { StateLine } from './parts';
import SectionHead from '../../../../../shared/ui/surface/SectionHead';

/**
 * Each office's named permissions: every live office, grouped by branch in the structure's order, with what it carries
 * now in the catalogue's words. A row opens that office's editor (the page's item). A state the reader must know is
 * said once over the list: offices grant nothing right now (the switch, or Government), nothing is released yet, or
 * the list was cut.
 */
export default function OfficesBlock({ editor, onOpen, onSetUp }: {
    editor: OfficeGrantsEditorRead;
    onOpen: (officeId: number) => void;
    /** Open the console's Government page (offered only to a viewer who may open it). */
    onSetUp?: () => void;
}) {
    const id = useId();
    const groups = [
        ...editor.branches.filter((b) => b.offices.length > 0).map((b) => ({ key: `b-${b.id}`, name: b.name, offices: b.offices })),
        ...(editor.unbranched.length > 0 ? [{ key: 'none', name: 'In no branch', offices: editor.unbranched }] : []),
    ];
    const labelOf = (name: string): string => {
        const r = editor.released.find((x) => x.name === name);
        return r ? wordsFor(r) : (editor.labels[name] ?? name);
    };
    return (
        <Panel as="section" aria-labelledby={`${id}-offices`} padding="none" header={<SectionHead as="h3" size="sm" id={`${id}-offices`} title="What each office carries" />} data-testid="offices-block">
            <div className="flex flex-col gap-2.5 px-4 pt-4 md:px-6">
                {!editor.governmentOn && <StateLine icon="fa-landmark" tone="warn" testId="offices-government-off">Government is off, so offices give nothing right now.</StateLine>}
                {editor.governmentOn && !editor.grantsEnabled && <StateLine icon="fa-power-off" tone="warn" testId="offices-grants-off">Offices don’t grant permissions here right now, so what each one names gives nothing until they do.</StateLine>}
                {editor.released.length === 0 && <StateLine icon="fa-lock" testId="offices-nothing-released">Nothing has been released for offices yet. Whoever manages permission sets chooses what offices may give.</StateLine>}
                {editor.saturated && <StateLine icon="fa-triangle-exclamation" tone="warn">There are more offices than one page lists, so some are missing here.</StateLine>}
            </div>
            {groups.length === 0 ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-4 md:px-6" data-testid="offices-none">
                    <p className="text-[13px] text-mute">No offices are set up yet.</p>
                    {onSetUp && <button type="button" onClick={onSetUp} className="text-[13px] font-semibold text-accent underline-offset-2 hover:underline max-md:min-h-11">Set up offices</button>}
                </div>
            ) : (
                <div className="sf-stagger flex flex-col gap-4 px-4 pb-4 pt-3 md:px-6" data-testid="offices-groups">
                    {groups.map((g) => (
                        <section key={g.key} aria-label={g.name} data-office-group={g.key}>
                            <div className="flex items-center gap-3">
                                {/* Ink on purpose: a group's label inside the card, under the card's accent header. */}
                                <MonoLabel as="h4" size="xs" weight="bold" tone="ink" className="tracking-[0.14em]">{g.name}</MonoLabel>
                                <span aria-hidden="true" className="h-px flex-1 bg-line-2" />
                            </div>
                            <ul className="mt-2 overflow-hidden divide-y divide-line-2 border-y border-line max-md:-mx-4 md:rounded-[11px] md:border">
                                {g.offices.map((o) => <OfficeRow key={o.id} office={o} editor={editor} labelOf={labelOf} onOpen={() => onOpen(o.id)} />)}
                            </ul>
                        </section>
                    ))}
                </div>
            )}
        </Panel>
    );
}

function OfficeRow({ office, editor, labelOf, onOpen }: {
    office: OfficeGrantsEditorOffice;
    editor: OfficeGrantsEditorRead;
    labelOf: (name: string) => string;
    onOpen: () => void;
}) {
    // A name that gives nothing because of the name itself (not on the released list, or never grantable) is marked where
    // it stands; the switch or Government being off is said once over the whole list instead.
    const marked = (n: string) => {
        const st = namedState(n, editor);
        return st === 'not_released' ? 'not on the list offices may give' : st === 'never' ? 'can never be given' : null;
    };
    return (
        <li data-office-row={office.id}>
            <button
                type="button"
                onClick={onOpen}
                className="grid min-h-14 w-full grid-cols-[20px_minmax(0,1fr)_12px] items-center gap-x-3.5 gap-y-1 px-4 py-3 text-left outline-hidden transition-[background-color] duration-150 hover:bg-ghost focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line"
                aria-label={`${office.name}: change what it carries`}
            >
                <i className={cx(office.icon || 'fa-solid fa-landmark', 'text-center text-[13px] text-accent')} aria-hidden="true" />
                <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-[13.5px] font-semibold text-ink">{office.name}</span>
                        {/* One rule with the editor: every seat with power says so, whatever makes it one. */}
                        {office.apex && <Chip size="sm" tone="neutral" data-testid="office-row-apex">Seat with power</Chip>}
                    </span>
                    <span className="mt-0.5 block text-[12.5px] leading-[1.45] text-mute" data-testid="office-row-carries">
                        {office.named.length === 0
                            ? 'Carries no permissions.'
                            : office.named.map((n, i) => {
                                const why = marked(n);
                                const sep = i === 0 ? '' : i === office.named.length - 1 ? ' and ' : ', ';
                                return (
                                    <React.Fragment key={n}>
                                        {sep}
                                        {why
                                            ? <span data-office-row-idle={n}><span className="text-faint line-through decoration-warn/60">{labelOf(n)}</span><span className="text-warn">{` (${why})`}</span></span>
                                            : labelOf(n)}
                                    </React.Fragment>
                                );
                            })}
                    </span>
                </span>
                <i className="fa-solid fa-chevron-right text-[10px] text-trace" aria-hidden="true" />
            </button>
        </li>
    );
}
