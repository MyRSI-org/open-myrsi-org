import React, { useEffect, useMemo, useState } from 'react';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useData } from '../../../../contexts/DataContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import AutoField from '../../../shared/ui/surface/AutoField';
import { DIAGRAM_NAME_MAX, diagramNameOf } from '../../../../lib/fleet/diagrams';
import { FLEET_REFUSALS } from '../../../../lib/fleet/refusals';
import { DIAGRAM_KIND_WORDS, DIAGRAM_READINGS, DIAGRAM_READING_WORDS, type DiagramReadingAs, type DiagramReadingView, type DiagramView } from '../../../../lib/fleet/diagrams';
import { diagramKeyOf } from '../../../../lib/addressable';
import { withViewTransition } from '../../../../lib/motion';
import { ActionButton, MonoLabel, PageBar, Segmented, type PageCrumb, type SegmentedOptions } from '../../../shared/ui';
import { fleetQuery, useFleetRead, type FleetRead } from '../useFleetRead';
import { useFleetAct } from '../useFleetAct';
import { FLEET_BODY, FLEET_PAGE_META } from '../shell/fleetPages';
import { BlockSkeleton, Unavailable } from '../shell/states';
import type { FleetShellApi } from '../shell/FleetShell';
import { archiveWords, landDiagram, savedWords } from './diagramModel';
import type { DiagramRun } from './DiagramDialogs';
import DiagramCanvas from './DiagramCanvas';
import { hearsDiagram } from './canvasModel';
import { ReadingTree } from './DiagramReading';
import { landReading, readingOf, readingPlaces } from './readingModel';
import GlanceTree, { GlanceSummary } from './GlanceTree';
import { glanceOfFormation, glanceOfPlaces } from './glanceModel';

/**
 * A diagram's record (`?view=fleet&diagram=<uuid>`, Fleet 1m): the kit PageBar's crumbs (Fleet › Diagrams › NAME), "Saved
 * 4 min ago", and for fleet staff (fleet:manage) its name edited in place at the head of the body and Archive (hidden from
 * anyone else, never greyed). It reads `fleet_diagram` itself: missing, archived, another org's and one on an operation
 * this reader does not read in full are the read's ONE 404, said as one line. The body (`data-diagram-body`) is the
 * canvas: it reads again on its own `{ diagramId }` signal and on the id-less hull and group ones, never on another
 * diagram's. Save as template sits in the canvas's acts, with the operation's.
 *
 * Read it as (Formation, Chain of command, By berth; never on a template) re-lays the same tiles from the live readings
 * (`fleet_diagram_reading`), in one View Transition folded under both reduce rules (lib/motion.ts); the drawing changes once
 * the new reading has landed, so the same tiles fly rather than a skeleton flashing between. The address carries the reading
 * (`&as=`, replaced, never pushed). A diagram is read on screen: it has no print.
 *
 * Fleet at a glance (w6-fleet, option A): the body opens At a glance, the reading drawn as a read-only structure tree
 * (GlanceTree) under the fleet's band (GlanceSummary); fleet staff alone get the switch to Edit layout, the tiles above,
 * which stay the editor, with the name field and the canvas's acts (the glance is read-only). Anyone else reads the tree
 * alone (the switch is hidden, never greyed).
 */
const READ_AS: SegmentedOptions = [
    { value: DIAGRAM_READINGS[0], label: DIAGRAM_READING_WORDS.formation },
    { value: DIAGRAM_READINGS[1], label: DIAGRAM_READING_WORDS.command },
    { value: DIAGRAM_READINGS[2], label: DIAGRAM_READING_WORDS.berth },
];

const VIEW_AS: SegmentedOptions = [
    { value: 'glance', label: 'At a glance' },
    { value: 'edit', label: 'Edit layout' },
];

export default function DiagramRecordPage({ diagramId, as = 'formation', shell }: { diagramId: string; as?: DiagramReadingAs; shell: FleetShellApi }) {
    const read = useFleetRead(fleetQuery('fleet_diagram', { id: diagramId }), landDiagram, hearsDiagram(diagramId));
    const { act, busy } = useFleetAct();
    const { rpcAction } = useData();
    const { confirm } = useNotification();
    const [nowMs] = useState(() => Date.now());
    const view = read.state.status === 'ok' ? read.state.data : null;
    const manage = shell.has('fleet:manage');
    // At a glance first; Edit layout is fleet staff's alone (the tiles are the editor).
    const [mode, setMode] = useState<'glance' | 'edit'>('glance');
    // The reading the address asks for, and the one drawn.
    const want = readingOf(as, view?.isTemplate ?? false);
    const [shown, setShown] = useState<DiagramReadingAs>(want);
    const reading = useFleetRead(want !== 'formation' && view !== null ? fleetQuery('fleet_diagram_reading', { id: diagramId, as: want }) : null, landReading, hearsDiagram(diagramId));
    const landed = want === 'formation' || reading.state.status !== 'loading';
    useEffect(() => {
        if (want !== shown && landed) withViewTransition(() => setShown(want), { kind: 'reading' });
    }, [want, shown, landed]);
    const pick = (next: string) => {
        const target = readingOf(next, false);
        if (target !== want) shell.readAs?.(diagramKeyOf({ kind: 'stored', id: diagramId, as: target }));
    };

    const run: DiagramRun = (async (action: string, payload: Record<string, unknown>, done: string | ((res: unknown) => string | null)) => {
        const res = await act(action, action, payload, done);
        read.reload();
        return res;
    }) as DiagramRun;

    // The name as typed: a name the server would refuse is said on the field's line and never sent.
    const rename = (value: string): Promise<void> => {
        const name = diagramNameOf(value);
        if (!name) return Promise.reject(new Error(FLEET_REFUSALS.DIAGRAM_NAME.words));
        return rpcAction('fleet:rename_diagram', { diagramId, name }).then(() => { read.reload(); });
    };

    const archive = async (d: DiagramView) => {
        const yes = await confirm({ ...archiveWords(d), confirmText: 'Archive', variant: 'danger' });
        if (!yes) return;
        const res = await act('fleet:archive_diagram', 'fleet:archive_diagram', { diagramId: d.id }, 'Archived.');
        if (res) shell.open('diagrams');
    };

    const crumbs: PageCrumb[] = [
        { label: 'Fleet', onClick: () => shell.open(null), hideNarrow: true },
        ...(shell.has(FLEET_PAGE_META.diagrams.permission) ? [{ label: FLEET_PAGE_META.diagrams.label, onClick: () => shell.open('diagrams') }] : []),
        { label: view?.name ?? 'Diagram' },
    ];
    const saved = view ? savedWords(view.updatedAt, nowMs) : null;
    const actions = view && manage ? (
        <>
            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === 'fleet:archive_diagram'} onClick={() => void archive(view)} data-testid="diagram-archive">Archive</ActionButton>
        </>
    ) : undefined;

    return (
        <div className="h-full flex flex-col overflow-hidden" data-testid="diagram-record">
            <PageBar icon="fa-rocket" crumbs={crumbs} meta={saved ?? undefined} actions={actions} />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className={FLEET_BODY} data-fleet-body="">
                    <div className="px-4 py-5 md:px-6 md:py-6 flex flex-col gap-4">
                        {read.state.status === 'loading' ? <BlockSkeleton rows={5} label="Loading the diagram" />
                            : read.state.status === 'missing' ? <p className="py-10 text-[15px] font-semibold text-ink" data-testid="diagram-missing">Diagram not found.</p>
                                : view === null ? <Unavailable what="the diagram" onRetry={read.reload} />
                                    : <DiagramBody view={view} manage={manage} shell={shell} run={run} busy={busy} onRetry={read.reload} want={want} shown={shown} reading={reading} onPick={pick} rename={manage ? rename : null} editing={manage && mode === 'edit'} onMode={manage ? setMode : undefined} />}
                    </div>
                </div>
            </div>
        </div>
    );
}

/** The diagram's kind and operation and Read it as, then what is drawn: the canvas, or a reading. */
function DiagramBody({ view, manage, shell, run, busy, onRetry, want, shown, reading, onPick, rename, editing, onMode }: {
    view: DiagramView; manage: boolean; shell: FleetShellApi; run: DiagramRun; busy: string | null; onRetry: () => void;
    want: DiagramReadingAs; shown: DiagramReadingAs; reading: FleetRead<DiagramReadingView>; onPick: (as: string) => void;
    /** Fleet staff's rename (null: the name is read in the crumbs alone). */
    rename: ((value: string) => Promise<void>) | null;
    /** The tiles (Edit layout, fleet staff) rather than the tree. */
    editing: boolean;
    /** Fleet staff's switch (absent: the tree alone, no switch drawn). */
    onMode?: (mode: 'glance' | 'edit') => void;
}) {
    const { brandingConfig } = useConfig();
    const kind = view.isTemplate ? `Template · ${DIAGRAM_KIND_WORDS[view.kind]}` : DIAGRAM_KIND_WORDS[view.kind];
    const data = reading.state.status === 'ok' && reading.state.data.as === shown ? reading.state.data : null;
    const laid = useMemo(() => (data ? readingPlaces(data) : null), [data]);
    const glance = useMemo(() => (editing ? null : shown === 'formation' ? glanceOfFormation(view) : laid ? glanceOfPlaces(laid.places, laid.outside.map((t) => t.tile), laid.withheld) : null), [editing, shown, view, laid]);
    const placeThem = manage ? () => (shown === 'command' ? shell.open('setup', null, { tab: 'groups' }) : shell.open('hulls', null, { berth: 'none' })) : undefined;
    let drawing: React.ReactNode;
    if (!editing && shown === 'formation' && !glance) drawing = <Unavailable what="the diagram" onRetry={onRetry} />;
    else if (!editing && glance) {
        const outside = glance.rows.some((r) => r.key === 'outside');
        // Each reading's tree keeps its layout for the tab (glanceMemory): a hull's record and Back, Edit layout and back.
        const memoryKey = `${shell.meId ?? 0}|${view.id}|${shown}`;
        drawing = (
            <div className="flex flex-col gap-4" data-testid={`diagram-glance-${shown}`}>
                <GlanceSummary counts={glance.counts} />
                <GlanceTree key={shown} tree={glance} label={`${view.name}, ${DIAGRAM_READING_WORDS[shown]}`} rootName={brandingConfig?.name?.trim() || view.name}
                    rootLine={`${view.name} · ${DIAGRAM_READING_WORDS[shown]}`} onOpenHull={(id) => shell.open(null, id)}
                    memoryKey={memoryKey}
                    act={outside && placeThem ? <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={placeThem} data-testid="reading-place-them">Place them</ActionButton> : undefined} />
            </div>
        );
    } else if (shown === 'formation') drawing = <DiagramCanvas view={view} manage={manage} has={shell.has} meId={shell.meId} run={run} busy={busy} onRetry={onRetry} />;
    else if (reading.state.status === 'loading') drawing = <BlockSkeleton rows={4} label="Loading the reading" />;
    else if (reading.state.status === 'missing') drawing = <p className="py-6 text-[15px] font-semibold text-ink" data-testid="diagram-missing">Diagram not found.</p>;
    else if (!laid) drawing = <Unavailable what={shown === 'command' ? 'the chain of command' : 'the berths'} onRetry={reading.reload} />;
    else {
        drawing = (
            <ReadingTree label={`${view.name} · ${DIAGRAM_READING_WORDS[shown]}`} places={laid.places} outside={laid.outside} withheld={laid.withheld}
                // Place them where each is placed: a group in Setup › Command groups; a berth on the hull itself, so the hulls
                // with no berth (Setup › Berths places no hull).
                onPlace={manage ? () => (shown === 'command' ? shell.open('setup', null, { tab: 'groups' }) : shell.open('hulls', null, { berth: 'none' })) : undefined} data-testid={`diagram-reading-${shown}`} />
        );
    }
    return (
        <div className="flex flex-col gap-4" data-diagram-body="" data-diagram-shown={shown}>
            {onMode && (
                // One row in both modes (the board's): the switch at its top right, the name field beside it under Edit
                // layout, so a press on the switch never moves it from under the pointer. On a phone the switch sits above.
                <div className="flex flex-col items-end gap-3 sm:flex-row-reverse sm:items-start sm:justify-between" data-diagram-head="">
                    <Segmented options={VIEW_AS} value={editing ? 'edit' : 'glance'} onChange={(v) => onMode(v === 'edit' ? 'edit' : 'glance')} label="Diagram view" size="sm" data-testid="diagram-view" />
                    {rename && editing && (
                        <div className="w-full min-w-0 max-sm:self-stretch sm:w-auto sm:max-w-md sm:flex-1" data-testid="diagram-rename" data-capture="classified">
                            <AutoField label="Name" record={view.id} value={view.name} required maxLength={DIAGRAM_NAME_MAX} send={rename} className="[&_input]:text-[15px] [&_input]:font-semibold" />
                        </div>
                    )}
                </div>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {!view.isTemplate && view.layout.status === 'ok' && (
                    <span className="flex flex-wrap items-center gap-2">
                        <MonoLabel as="span" size="xs" tone="mute" className="tracking-[0.14em]" aria-hidden="true">Read it as</MonoLabel>
                        <Segmented options={READ_AS} value={want} onChange={onPick} label="Read it as" size="sm" data-testid="diagram-read-as" />
                    </span>
                )}
                <MonoLabel as="span" size="xs" tone="accent" weight="semibold" className="tracking-[0.14em]" data-diagram-kind="">{kind}</MonoLabel>
                {view.operation && <span className="text-[12.5px] text-ink-2" data-diagram-operation="">{`Attached to ${view.operation.name}`}</span>}
            </div>
            {drawing}
        </div>
    );
}
