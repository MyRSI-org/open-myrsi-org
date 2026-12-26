import React, { useMemo, useState } from 'react';
import {
    DIAGRAM_KIND_WORDS, DIAGRAM_NAME_MAX, ELEMENT_NAME_MAX, ELEMENT_PURPOSE_MAX, diagramNameOf, elementNameOf, elementPurposeOf,
    type DiagramCardView, type DiagramKind, type DiagramLibraryView,
} from '../../../../lib/fleet/diagrams';
import { ActionButton, ChoiceCard, Field, Modal, Segmented, Select, TextInput, type SegmentedOptions } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { leftOutWords, type DiagramStart } from './diagramModel';
import { useOpenOperations } from './useOpenOperations';
import { FOCUS_TO_HEADING } from '../../../shared/focusHome';

/**
 * The diagram's dialogs (Fleet 1m), each a kit Modal with the one write it makes and the server's refusal in its own words
 * (useFleetAct). Every one is fleet staff's (`fleet:manage`, the key every diagram writer is mapped to): the screen draws
 * none of them for anyone else (hidden, never greyed), and every id they send is checked again on the server.
 *
 *   NewDiagramDialog    Blank, From a template (the product set and the org's), From an operation's ORBAT (the operations
 *                       the viewer sees, before they close; offered only to an operations reader)   fleet:create_diagram
 *   RenameDialog        the name, 1 to 60                                                              fleet:rename_diagram
 *   SaveTemplateDialog  a copy as one of the org's templates, its wants only                          fleet:save_template
 *
 * What a copy left out (`leftOut`) is said in words, never dropped silently.
 */
export type DiagramRun = <T = unknown>(action: string, payload: Record<string, unknown>, done: string | ((res: T) => string | null)) => Promise<T | null>;

interface DialogBase { busy: boolean; onClose: () => void; run: DiagramRun }

type Products = NonNullable<DiagramLibraryView['templates']>;

const footer = (busy: boolean, onClose: () => void, primary: string, testId: string, ready: boolean) => (
    <>
        <ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton>
        <ActionButton type="submit" variant="primary" loading={busy} disabled={!ready} data-testid={testId}>{primary}</ActionButton>
    </>
);

const KINDS: SegmentedOptions = [
    { value: 'formation', label: DIAGRAM_KIND_WORDS.formation },
    { value: 'task', label: DIAGRAM_KIND_WORDS.task },
];

export interface NewDiagramStart { start: DiagramStart; template?: string; name?: string }

export function NewDiagramDialog({ products, orgTemplates, initial, fromOperation, busy, onClose, run, onCreated }: DialogBase & {
    /** The product templates the library read sent (fleet staff's); null when it did not. */
    products: Products | null;
    /** The org's own templates among the library pages read. */
    orgTemplates: readonly DiagramCardView[];
    initial?: NewDiagramStart;
    /** The viewer reads operations (operations:view or manage): From an operation's ORBAT is offered. */
    fromOperation: boolean;
    onCreated: (diagramId: string) => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const [start, setStart] = useState<DiagramStart>(initial?.start ?? 'blank');
    const [template, setTemplate] = useState(initial?.template ?? '');
    const [operation, setOperation] = useState('');
    const [kind, setKind] = useState<DiagramKind>('formation');
    const [name, setName] = useState(initial?.name ?? '');
    const [typed, setTyped] = useState(initial?.name !== undefined);
    const ops = useOpenOperations(start === 'operation');

    const templateName = (from: string): string | null => {
        if (from.startsWith('template:')) return products?.find((t) => `template:${t.key}` === from)?.name ?? null;
        if (from.startsWith('diagram:')) return orgTemplates.find((t) => `diagram:${t.id}` === from)?.name ?? null;
        return null;
    };
    // A name not typed follows the choice (the template's, the operation's), as a starting point.
    const follow = (next: string | null) => { if (!typed && next) setName(next.slice(0, DIAGRAM_NAME_MAX)); };

    const from = start === 'blank' ? 'blank' : start === 'template' ? template : operation ? `operation:${operation}` : '';
    const sendsKind = start !== 'template';
    const ready = diagramNameOf(name) !== null && from !== '';
    const options = [
        { value: 'blank' as const, title: 'Blank', icon: 'fa-square' },
        { value: 'template' as const, title: 'From a template', icon: 'fa-clone' },
        ...(fromOperation && ops.state !== 'withheld' ? [{ value: 'operation' as const, title: "From an operation's ORBAT", icon: 'fa-crosshairs' }] : []),
    ];

    const submit = () => {
        if (!ready) return;
        const said = (res: { leftOut?: unknown }) => {
            const left = leftOutWords(res?.leftOut, start === 'operation' ? 'operation' : 'diagram');
            return left ? `Created. ${left}` : 'Created.';
        };
        void run<{ diagramId?: unknown; leftOut?: unknown }>('fleet:create_diagram', { name: name.trim(), from, ...(sendsKind ? { kind } : {}) }, said).then((res) => {
            if (res && typeof res.diagramId === 'string') onCreated(res.diagramId);
        });
    };

    return (
        <Modal open onClose={onClose} title="New diagram" size="standard" dirty={typed && name !== ''} confirmDiscard={discardQuestion}
            onSubmit={submit} footer={footer(busy, onClose, 'Create', 'diagram-create', ready)}>
            <div className="flex flex-col gap-4" data-testid="new-diagram">
                <ChoiceCard name="diagram-start" legend="Start from" hideLegend columns={options.length === 3 ? 3 : 2} density="compact" value={start}
                    onChange={(v) => { setStart(v); if (v === 'template') follow(templateName(template)); }} options={options} />
                {start === 'template' && (
                    <Field label="Template">
                        <Select value={template} onChange={(e) => { setTemplate(e.target.value); follow(templateName(e.target.value)); }} data-testid="diagram-template">
                            <option value="">Pick a template</option>
                            {products && products.length > 0 && (
                                <optgroup label="Ready to fill">
                                    {products.map((t) => <option key={t.key} value={`template:${t.key}`}>{`${t.name} · ${DIAGRAM_KIND_WORDS[t.kind]}`}</option>)}
                                </optgroup>
                            )}
                            {orgTemplates.length > 0 && (
                                <optgroup label="Your org's">
                                    {orgTemplates.map((t) => <option key={t.id} value={`diagram:${t.id}`}>{`${t.name} · ${DIAGRAM_KIND_WORDS[t.kind]}`}</option>)}
                                </optgroup>
                            )}
                        </Select>
                    </Field>
                )}
                {start === 'operation' && (ops.state === 'loading' ? <BlockSkeleton rows={1} label="Loading the operations" />
                    : ops.state === 'withheld' ? <p className="text-[12.5px] text-mute" data-testid="ops-withheld">{"You can't see the operations."}</p>
                    : ops.state === 'unavailable' && ops.open.length === 0 ? <Unavailable what="the operations" onRetry={ops.retry} />
                        : ops.open.length === 0 ? <p className="text-[12.5px] text-mute" data-testid="diagram-no-ops">No operation open to draw from.</p> : (
                            <Field label="Operation">
                                <Select value={operation} onChange={(e) => { setOperation(e.target.value); follow(ops.open.find((o) => o.id === e.target.value)?.name ?? null); }} data-testid="diagram-operation">
                                    <option value="">Pick an operation</option>
                                    {ops.open.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                                </Select>
                                {ops.state === 'unavailable' && <RefreshFailed onRetry={ops.retry} />}
                            </Field>
                        ))}
                <Field label="Name" required>
                    <TextInput value={name} maxLength={DIAGRAM_NAME_MAX} onChange={(e) => { setName(e.target.value); setTyped(true); }} data-testid="diagram-name" />
                </Field>
                {sendsKind && (
                    <Field label="Kind">
                        <Segmented label="Kind" value={kind} onChange={(v) => setKind(v === 'task' ? 'task' : 'formation')} options={KINDS} data-testid="diagram-kind" />
                    </Field>
                )}
            </div>
        </Modal>
    );
}

export function RenameDialog({ diagram, busy, onClose, run }: DialogBase & { diagram: { id: string; name: string } }) {
    const discardQuestion = useDiscardQuestion();
    const [name, setName] = useState(diagram.name);
    const ready = diagramNameOf(name) !== null && name.trim() !== diagram.name;
    return (
        <Modal open onClose={onClose} title={`Rename ${diagram.name}`} size="confirm" dirty={name !== diagram.name} confirmDiscard={discardQuestion}
            onSubmit={() => { if (ready) void run('fleet:rename_diagram', { diagramId: diagram.id, name: name.trim() }, 'Renamed.').then((res) => { if (res) onClose(); }); }}
            footer={footer(busy, onClose, 'Rename', 'diagram-rename-save', ready)}>
            <Field label="Name" required>
                <TextInput value={name} maxLength={DIAGRAM_NAME_MAX} onChange={(e) => setName(e.target.value)} autoFocus data-testid="diagram-rename-name" />
            </Field>
        </Modal>
    );
}

export function SaveTemplateDialog({ diagram, busy, onClose, run }: DialogBase & { diagram: { id: string; name: string } }) {
    const discardQuestion = useDiscardQuestion();
    const [name, setName] = useState(diagram.name);
    const ready = diagramNameOf(name) !== null;
    const said = (res: { leftOut?: unknown }) => {
        const left = leftOutWords(res?.leftOut, 'diagram');
        return left ? `Saved as a template. ${left}` : 'Saved as a template.';
    };
    return (
        <Modal open onClose={onClose} title={`Save ${diagram.name} as a template`} size="confirm" dirty={name !== diagram.name} confirmDiscard={discardQuestion}
            onSubmit={() => { if (ready) void run<{ leftOut?: unknown }>('fleet:save_template', { diagramId: diagram.id, name: name.trim() }, said).then((res) => { if (res) onClose(); }); }}
            footer={footer(busy, onClose, 'Save as template', 'diagram-template-save', ready)}>
            <Field label="Template name" required>
                <TextInput value={name} maxLength={DIAGRAM_NAME_MAX} onChange={(e) => setName(e.target.value)} autoFocus data-testid="diagram-template-name" />
            </Field>
        </Modal>
    );
}

/**
 * Make this the op's ORBAT (fleet:attach_diagram); the operations this member RUNS (operations:manage, or the ones they
 * own), before they close; the server asks again (`isOperationStaff`, OP_CLOSED, OP_HAS_DIAGRAM, STALE).
 */
export function AttachDialog({ diagram, runsAll, meId, busy, onClose, run }: DialogBase & { diagram: { id: string; name: string }; runsAll: boolean; meId: number | null }) {
    const discardQuestion = useDiscardQuestion();
    const ops = useOpenOperations(true);
    const mine = useMemo(() => ops.open.filter((o) => runsAll || (meId !== null && o.ownerId === meId)), [ops.open, runsAll, meId]);
    const [operation, setOperation] = useState('');
    const chosen = mine.find((o) => o.id === operation) ?? null;
    return (
        <Modal open onClose={onClose} title={`Make ${diagram.name} an operation's ORBAT`} size="confirm" dirty={operation !== ''} confirmDiscard={discardQuestion}
            onSubmit={() => { if (chosen) void run('fleet:attach_diagram', { diagramId: diagram.id, operationId: chosen.id }, `Attached to ${chosen.name}.`).then((res) => { if (res) onClose(); }); }}
            footer={footer(busy, onClose, 'Attach', 'diagram-attach-save', chosen !== null)}>
            {ops.state === 'loading' ? <BlockSkeleton rows={1} label="Loading the operations" />
                : ops.state === 'withheld' ? <p className="text-[12.5px] text-mute" data-testid="ops-withheld">{"You can't see the operations."}</p>
                : ops.state === 'unavailable' && mine.length === 0 ? <Unavailable what="the operations" onRetry={ops.retry} />
                    : mine.length === 0 ? <p className="text-[12.5px] text-mute" data-testid="diagram-attach-none">No operation you run is open.</p> : (
                        <Field label="Operation" required>
                            <Select value={operation} onChange={(e) => setOperation(e.target.value)} data-testid="diagram-attach-operation">
                                <option value="">Pick an operation</option>
                                {mine.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                            </Select>
                            {ops.state === 'unavailable' && <RefreshFailed onRetry={ops.retry} />}
                        </Field>
                    )}
        </Modal>
    );
}

/** A refresh of the operations that failed over a list on hand: the list stays, and this says so with Try again. */
function RefreshFailed({ onRetry }: { onRetry: () => void }) {
    return (
        <div ref={FOCUS_TO_HEADING} role="status" className="mt-1 flex flex-wrap items-center gap-x-3" data-testid="ops-refresh-failed">
            <span className="text-[12px] text-warn">{"Couldn't refresh."}</span>
            <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onRetry}>Try again</ActionButton>
        </div>
    );
}

/** Add a group (fleet:add_element); its name and purpose; it lands under everything drawn, 8 by 2. */
export function AddGroupDialog({ diagram, area, busy, onClose, run }: DialogBase & { diagram: { id: string }; area: { col: number; row: number; cols: number; rows: number } }) {
    const discardQuestion = useDiscardQuestion();
    const [name, setName] = useState('');
    const [purpose, setPurpose] = useState('');
    const ready = elementNameOf(name) !== null && elementPurposeOf(purpose) !== null;
    return (
        <Modal open onClose={onClose} title="Add a group" size="confirm" dirty={name !== '' || purpose !== ''} confirmDiscard={discardQuestion}
            onSubmit={() => { if (ready) void run('fleet:add_element', { diagramId: diagram.id, name: name.trim(), purpose: purpose.trim(), ...area }, 'Group added.').then((res) => { if (res) onClose(); }); }}
            footer={footer(busy, onClose, 'Add', 'diagram-group-save', ready)}>
            <Field label="Name" required>
                <TextInput value={name} maxLength={ELEMENT_NAME_MAX} onChange={(e) => setName(e.target.value)} autoFocus data-testid="diagram-group-name" />
            </Field>
            <Field label="Purpose">
                <TextInput value={purpose} maxLength={ELEMENT_PURPOSE_MAX} onChange={(e) => setPurpose(e.target.value)} data-testid="diagram-group-purpose" />
            </Field>
        </Modal>
    );
}
