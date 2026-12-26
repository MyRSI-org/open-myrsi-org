import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import apiService from '../../../../services/apiService';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { DiagramCardView, DiagramLibraryView, DiagramLiveCards } from '../../../../lib/fleet/diagrams';
import { DiagramCard, DiagramNewCard, Pager, useCursorPages, type DiagramCardAct } from '../../../shared/ui';
import { FLEET_UPDATE_EVENT, fleetQuery } from '../useFleetRead';
import { useFleetAct } from '../useFleetAct';
import { BlockSkeleton, Unavailable } from '../shell/states';
import type { FleetShellApi } from '../shell/FleetShell';
import { archiveWords, cardKindWord, cardLine, landDiagramLibrary, libraryMeta } from './diagramModel';
import { NewDiagramDialog, RenameDialog, SaveTemplateDialog, type DiagramRun, type NewDiagramStart } from './DiagramDialogs';

/**
 * Fleet › Diagrams, the library (Fleet 1m): every fleet reader's (fleet:view), the org's stored diagrams and its own
 * templates as cards, newest change first, 25 a page from the server's keyset (`fleet_diagrams`), walked by the kit Pager
 * (Newer, Older). Each card says what is on it (hulls, empty slots, hulls kept private: counted, never named) and the
 * operation it is attached to only where the read names it; a diagram on an operation this reader may not read in full is
 * no card at all (the server's ONE 404). Fleet staff (fleet:manage, the key every diagram writer is mapped to) also get New
 * diagram (Blank, From a template, From an operation's ORBAT) and each card's Rename, Save as template and Archive, and a
 * template's Use it; nobody else sees them (hidden, never greyed; a Client never reaches Fleet). A read that failed says so
 * in words and offers Try again, never "0 saved" or an empty library; "No diagrams yet" only on a success.
 */
type Dialog =
    | { kind: 'new'; initial?: NewDiagramStart }
    | { kind: 'rename' | 'template'; card: DiagramCardView };

export default function DiagramsPage({ shell }: { shell: FleetShellApi }) {
    const manage = shell.has('fleet:manage');
    const { confirm } = useNotification();
    const { act, busy } = useFleetAct();
    const [products, setProducts] = useState<NonNullable<DiagramLibraryView['templates']> | null>(null);
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const [live, setLive] = useState<DiagramLiveCards | null>(null);
    const listRef = useRef<HTMLUListElement>(null);

    // ⌘K's New diagram (fleet staff): the dialog, once (MarketplaceShell's pattern), then the flow is cleared.
    const { act: shellAct = null, clearAct } = shell;
    const [seenAct, setSeenAct] = useState<typeof shellAct>(null);
    if (shellAct !== seenAct) {
        setSeenAct(shellAct);
        if (shellAct === 'new-diagram' && manage) setDialog({ kind: 'new' });
    }
    useEffect(() => { if (shellAct !== null) clearAct?.(); }, [shellAct, clearAct]);

    const load = useCallback(async (cursor: string | null) => {
        const view = landDiagramLibrary(await apiService.getStateSubset(fleetQuery('fleet_diagrams', { cursor: cursor ?? undefined })));
        if (!view || view.diagrams.status !== 'ok') throw new Error('The diagrams could not be read.');
        if (cursor === null) {
            setProducts(view.templates ?? null);
            setLive(view.live ?? null);
        }
        return { rows: view.diagrams.rows, next: view.diagrams.next };
    }, []);
    const pages = useCursorPages<DiagramCardView, string>(load);
    const { refresh } = pages;

    // A diagram changed somewhere (the `{ diagramId }` relay), or the tab came back: page 1 is read again in place.
    useEffect(() => {
        const on = () => refresh();
        const seen = () => { if (document.visibilityState === 'visible') refresh(); };
        window.addEventListener(FLEET_UPDATE_EVENT, on);
        document.addEventListener('visibilitychange', seen);
        return () => { window.removeEventListener(FLEET_UPDATE_EVENT, on); document.removeEventListener('visibilitychange', seen); };
    }, [refresh]);

    const ready = pages.status !== 'error' && (pages.status === 'ready' || pages.readPages > 0);
    const complete = ready && pages.page === 1 && !pages.hasOlder;
    const setMeta = shell.setMeta;
    const meta = libraryMeta(ready ? pages.rows : null, complete);
    useEffect(() => { setMeta?.(meta); }, [setMeta, meta]);
    useEffect(() => () => setMeta?.(null), [setMeta]);

    const run: DiagramRun = useCallback(async (action, payload, done) => {
        const res = await act(action, action, payload, done);
        refresh();
        return res;
    }, [act, refresh]) as DiagramRun;

    const orgTemplates = useMemo(() => pages.readRows.filter((r) => r.isTemplate), [pages.readRows]);

    const archive = async (card: DiagramCardView) => {
        const words = archiveWords(card);
        const yes = await confirm({ ...words, confirmText: 'Archive', variant: 'danger' });
        if (yes) await run('fleet:archive_diagram', { diagramId: card.id }, 'Archived.');
    };

    const actsOf = (card: DiagramCardView): DiagramCardAct[] => {
        if (!manage) return [];
        return [
            ...(card.isTemplate ? [{ key: 'use', label: 'Use it', onClick: () => setDialog({ kind: 'new', initial: { start: 'template', template: `diagram:${card.id}` } }) }] : []),
            { key: 'rename', label: 'Rename', onClick: () => setDialog({ kind: 'rename', card }) },
            ...(card.isTemplate ? [] : [{ key: 'template', label: 'Save as template', onClick: () => setDialog({ kind: 'template', card }) }]),
            { key: 'archive', label: 'Archive', loading: busy === 'fleet:archive_diagram', onClick: () => void archive(card) },
        ];
    };

    const newCard = manage ? <DiagramNewCard onClick={() => setDialog({ kind: 'new' })} data-testid="diagram-new" /> : null;
    const firstLoad = pages.status === 'loading' && pages.readPages === 0;
    // Empty only on a success with nothing further (a page the server thinned to nothing still has an Older).
    const empty = pages.status === 'ready' && pages.rows.length === 0 && pages.page === 1 && !pages.hasOlder;
    return (
        <div className="px-4 py-5 md:px-6 md:py-6 flex flex-col gap-4" data-testid="fleet-page-diagrams">
            {firstLoad ? <BlockSkeleton rows={4} label="Loading the diagrams" /> : pages.status === 'error' && pages.rows.length === 0 ? (
                <div className="flex flex-col gap-4">
                    <Unavailable what="the diagrams" onRetry={pages.retry} />
                    {newCard && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">{newCard}</div>}
                </div>
            ) : (
                <>
                    {pages.page === 1 && live && <LiveCards live={live} onOpen={(key) => shell.openDiagram?.(key)} onRetry={refresh} />}
                    {empty && <p className="text-[13px] text-mute" data-testid="diagrams-empty">No diagrams yet.</p>}
                    {(pages.rows.length > 0 || (newCard && pages.page === 1)) && (
                        <ul ref={listRef} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 outline-hidden" aria-label="Diagrams" data-testid="diagrams-list" key={pages.page}>
                            {pages.rows.map((card) => (
                                <li key={card.id} className="flex">
                                    <DiagramCard className="flex-1" name={card.name} kind={cardKindWord(card)} line={cardLine(card)} lit={card.operation !== undefined}
                                        marks={{ ships: card.ships, slots: card.slots, withheld: card.withheld }} onOpen={() => shell.openDiagram?.(card.id)}
                                        acts={actsOf(card)} data-testid={`diagram-card-${card.id}`} />
                                </li>
                            ))}
                            {newCard && pages.page === 1 && <li className="flex">{newCard}</li>}
                        </ul>
                    )}
                    {pages.status === 'error' && <Unavailable what="the next page" onRetry={pages.retry} />}
                    {pages.status !== 'error' && (
                        <Pager page={pages.page} pages={null} hasNext={pages.hasOlder} words="time" noun="diagrams" nounOne="diagram" order="newest change first"
                            total={complete ? pages.rows.length : undefined} busy={pages.status === 'loading'} focusRef={listRef} label="Diagram pages"
                            onPage={(p) => (p > pages.page ? pages.older() : pages.newer())} />
                    )}
                </>
            )}
            {dialog?.kind === 'new' && (
                <NewDiagramDialog products={products} orgTemplates={orgTemplates} initial={dialog.initial}
                    fromOperation={shell.has('operations:view') || shell.has('operations:manage')}
                    busy={busy !== null} onClose={() => setDialog(null)} run={run} onCreated={(id) => { setDialog(null); shell.openDiagram?.(id); }} />
            )}
            {dialog?.kind === 'rename' && <RenameDialog diagram={dialog.card} busy={busy !== null} onClose={() => setDialog(null)} run={run} />}
            {dialog?.kind === 'template' && <SaveTemplateDialog diagram={dialog.card} busy={busy !== null} onClose={() => setDialog(null)} run={run} />}
        </div>
    );
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/**
 * The two live diagrams on page one; the chain of command and a berth map per site. A block that was not read says so,
 * never a card of zeros.
 */
function LiveCards({ live, onOpen, onRetry }: { live: DiagramLiveCards; onOpen: (key: string) => void; onRetry: () => void }) {
    const c = live.command;
    const maps = live.berthMaps;
    const commandOk = c.status === 'ok' && isCount(c.groups) && isCount(c.hulls) && isCount(c.withheld) ? c : null;
    const mapRows = maps.status === 'ok' && Array.isArray(maps.rows) ? maps.rows.filter((m) => isCount(m.siteId) && typeof m.name === 'string' && isCount(m.berths) && isCount(m.hulls)) : null;
    return (
        <div className="flex flex-col gap-3" data-diagrams-live="">
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Live diagrams" data-testid="diagrams-live-list">
                {commandOk && (
                    <li className="flex">
                        <DiagramCard className="flex-1" name="Chain of command" kind="Live · Command"
                            line={[plural(commandOk.groups, 'group', 'groups'), plural(commandOk.hulls, 'hull', 'hulls'), ...(commandOk.withheld > 0 ? [`${commandOk.withheld.toLocaleString('en-GB')} kept private`] : [])].join(' · ')}
                            marks={{ ships: commandOk.hulls, slots: 0, withheld: commandOk.withheld }} onOpen={() => onOpen('command')} data-testid="diagram-card-command" />
                    </li>
                )}
                {(mapRows ?? []).map((m) => (
                    <li key={m.siteId} className="flex">
                        <DiagramCard className="flex-1" name={m.name} kind="Live · Berth map" line={`${plural(m.berths, 'berth', 'berths')} · ${plural(m.hulls, 'hull', 'hulls')}`}
                            marks={{ ships: m.hulls, slots: 0, withheld: 0 }} onOpen={() => onOpen(`berth:${m.siteId}`)} data-testid={`diagram-card-berth-${m.siteId}`} />
                    </li>
                ))}
            </ul>
            {/* Each says it could not be read with Try again (page one read again in place), never a card of zeros. */}
            {!commandOk && <Unavailable what="the chain of command" onRetry={onRetry} />}
            {mapRows === null && <Unavailable what="the berth maps" onRetry={onRetry} />}
        </div>
    );
}
